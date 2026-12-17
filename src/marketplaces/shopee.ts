import { createHash } from "node:crypto";
import { httpRequest, IntegrationError } from "../http";
import type { ProductInfo } from "../types";

const SHOPEE_ENDPOINT = "https://open-api.affiliate.shopee.com.br/graphql";

export interface ShopeeCreds {
  appId: string;
  appSecret: string;
}

export interface ShopeeConversion {
  url: string;
  product: ProductInfo | null;
  trackingConfirmed: boolean;
}

function mapShopeeError(raw: string): IntegrationError {
  const lower = raw.toLowerCase();
  if (lower.includes("signature") || lower.includes("credential") || lower.includes("unauthor") || lower.includes("auth")) {
    return new IntegrationError("SHOPEE_AUTH", "As credenciais da Shopee foram recusadas. Confira AppID e App Secret no painel.", raw);
  }
  if (lower.includes("rate") || lower.includes("limit") || lower.includes("frequen")) {
    return new IntegrationError("SHOPEE_RATE_LIMIT", "A Shopee limitou as requisições por agora. Tente novamente em instantes.", raw);
  }
  if (lower.includes("invalid") || lower.includes("origin") || lower.includes("url")) {
    return new IntegrationError("SHOPEE_INVALID_URL", "A Shopee recusou este link de produto.", raw);
  }
  return new IntegrationError("SHOPEE_API_ERROR", "A Shopee retornou um erro ao processar o link. Tente novamente em instantes.", raw);
}

/** Assina e envia uma chamada GraphQL à API oficial do Shopee Afiliados. */
async function shopeeGraphql(creds: ShopeeCreds, query: string, timeoutMs = 20_000): Promise<any> {
  if (!creds.appId || !creds.appSecret) {
    throw new IntegrationError("SHOPEE_NOT_CONFIGURED", "A integração com a Shopee ainda não foi configurada.");
  }
  const payload = JSON.stringify({ query });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHash("sha256")
    .update(`${creds.appId}${timestamp}${payload}${creds.appSecret}`, "utf8")
    .digest("hex");

  const result = await httpRequest(
    "shopee",
    SHOPEE_ENDPOINT,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `SHA256 Credential=${creds.appId}, Timestamp=${timestamp}, Signature=${signature}`,
      },
      body: payload,
    },
    { timeoutMs },
  );

  if (!result.ok) {
    const raw = result.data?.errors?.[0]?.message || `HTTP ${result.status}`;
    throw mapShopeeError(String(raw));
  }
  const apiErrors = result.data?.errors;
  if (Array.isArray(apiErrors) && apiErrors.length > 0) {
    throw mapShopeeError(String(apiErrors[0]?.message ?? "erro desconhecido"));
  }
  if (!result.data || typeof result.data !== "object" || !("data" in result.data)) {
    throw new IntegrationError("SHOPEE_INVALID_RESPONSE", "A Shopee retornou uma resposta inesperada.", result.text.slice(0, 300));
  }
  return result.data.data;
}

function parsePrice(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(String(value).replace(",", "."));
  return Number.isFinite(number) && number > 0 ? number : null;
}

function optionalInt(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

function safeImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Teste somente leitura: autentica e consulta uma oferta por item/shop ID.
 * A busca por palavra-chave da Shopee tem limite próprio e pode retornar erro 10000 em chamadas seguidas,
 * por isso o teste de conexão usa uma consulta direta por IDs (a mesma usada na conversão).
 */
export async function testShopee(creds: ShopeeCreds): Promise<{ status: "connected"; message: string }> {
  const data = await shopeeGraphql(
    creds,
    `{ productOfferV2(itemId: 22494456015, shopId: 1396355892, limit: 1) { nodes { productName } pageInfo { page limit hasNextPage } } }`,
    15_000,
  );
  const nodes = data?.productOfferV2?.nodes;
  if (!Array.isArray(nodes)) {
    throw new IntegrationError("SHOPEE_INVALID_RESPONSE", "A Shopee respondeu sem a lista de produtos.");
  }
  return { status: "connected", message: "Conexão autenticada com a API oficial do Shopee Afiliados." };
}

/** Busca os dados públicos de oferta do produto. Retorna null se o produto não estiver no catálogo de afiliados. */
export async function fetchShopeeProduct(creds: ShopeeCreds, shopId: string, itemId: string): Promise<(ProductInfo & { offerLink: string | null }) | null> {
  if (!/^\d+$/.test(shopId) || !/^\d+$/.test(itemId)) return null;
  const query = `{ productOfferV2(itemId: ${itemId}, shopId: ${shopId}, limit: 1) { nodes { productName price priceMin priceMax imageUrl productLink offerLink shopName itemId shopId priceDiscountRate ratingStar } pageInfo { page limit hasNextPage } } }`;
  const data = await shopeeGraphql(creds, query);
  const node = data?.productOfferV2?.nodes?.[0];
  if (!node) return null;
  return {
    title: node.productName ? String(node.productName).slice(0, 500) : null,
    price: parsePrice(node.price ?? node.priceMin),
    originalPrice: null,
    discountPercent: optionalInt(node.priceDiscountRate),
    currency: "BRL",
    imageUrl: safeImageUrl(node.imageUrl),
    shopName: node.shopName ? String(node.shopName).slice(0, 200) : null,
    offerLink: typeof node.offerLink === "string" ? node.offerLink : null,
  };
}

function validateShopeeShortLink(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new IntegrationError("SHOPEE_INVALID_LINK", "A Shopee não retornou um link de afiliado válido.", raw);
  }
  const host = url.hostname.toLowerCase();
  const allowed = host === "s.shopee.com.br" || host === "shope.ee" || host === "shp.ee" || (host.endsWith(".shopee.com.br") && host !== "shopee.com.br");
  if (url.protocol !== "https:" || !allowed) {
    throw new IntegrationError("SHOPEE_INVALID_LINK", "A Shopee não retornou um link de afiliado válido.", raw);
  }
  return url;
}

/** Confere se o link curto redireciona com os parâmetros de rastreamento da nossa conta. */
async function confirmTracking(shortLink: string, appId: string): Promise<boolean> {
  try {
    const result = await httpRequest(
      "shopee",
      shortLink,
      { method: "GET", redirect: "manual", headers: { "User-Agent": "KuporaLinkBot/1.0" } },
      { timeoutMs: 8_000 },
    );
    if (![301, 302, 303, 307, 308].includes(result.status)) return false;
    const location = result.headers.get("location");
    if (!location) return false;
    const target = new URL(location, shortLink);
    const source = target.searchParams.get("utm_source") ?? "";
    const mmpPid = target.searchParams.get("mmp_pid") ?? "";
    const medium = (target.searchParams.get("utm_medium") ?? "").toLowerCase();
    return medium === "affiliates" && (source === `an_${appId}` || mmpPid === `an_${appId}`);
  } catch {
    return false;
  }
}

/** Gera o link curto de afiliado pela mutação oficial e valida o resultado retornado. */
export async function convertShopee(creds: ShopeeCreds, originUrl: string, shopId: string, itemId: string): Promise<ShopeeConversion> {
  const product = await fetchShopeeProduct(creds, shopId, itemId);
  if (!product) {
    throw new IntegrationError(
      "SHOPEE_PRODUCT_NOT_FOUND",
      "Produto não encontrado no catálogo do Shopee Afiliados. Confira se o link é de um produto disponível.",
    );
  }
  const mutation = `mutation { generateShortLink(input: {originUrl: ${JSON.stringify(originUrl)}}) { shortLink } }`;
  const data = await shopeeGraphql(creds, mutation);
  const dataShort = data?.generateShortLink?.shortLink;
  if (typeof dataShort !== "string" || !dataShort) {
    throw new IntegrationError("SHOPEE_EMPTY_LINK", "A Shopee não retornou o link de afiliado. Tente novamente.");
  }
  validateShopeeShortLink(dataShort);
  const trackingConfirmed = await confirmTracking(dataShort, creds.appId);
  const { offerLink: _offerLink, ...productInfo } = product;
  return { url: dataShort, product: productInfo, trackingConfirmed };
}
