import { httpRequest, IntegrationError } from "../http";
import type { ProductInfo } from "../types";

const API_URL = "https://creatorsapi.amazon/catalog/v1/getItems";
const TOKEN_URLS: Record<string, string> = {
  "3.1": "https://api.amazon.com/auth/o2/token",
  "3.2": "https://api.amazon.co.uk/auth/o2/token",
  "3.3": "https://api.amazon.co.jp/auth/o2/token",
};

export interface AmazonCreds {
  clientId: string;
  clientSecret: string;
  partnerTag: string;
  credentialVersion: string;
  marketplace: string;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedToken>();

function cacheKey(creds: AmazonCreds): string {
  return `${creds.clientId}|${creds.credentialVersion}|${creds.marketplace}`;
}

async function fetchToken(creds: AmazonCreds): Promise<string> {
  const tokenUrl = TOKEN_URLS[creds.credentialVersion];
  if (!tokenUrl) {
    throw new IntegrationError("AMAZON_INVALID_VERSION", "Versão de credencial da Amazon inválida (use 3.1, 3.2 ou 3.3).");
  }
  const result = await httpRequest(
    "amazon",
    tokenUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        scope: "creatorsapi::default",
      }),
    },
    { timeoutMs: 15_000 },
  );
  if (!result.ok || !result.data?.access_token) {
    const detail = result.data?.error_description || result.data?.error || `HTTP ${result.status}`;
    throw new IntegrationError("AMAZON_AUTH", "A Amazon recusou as credenciais da Creators API. Confira Client ID, Client Secret e versão.", String(detail), result.status);
  }
  const expiresIn = Number(result.data.expires_in) || 3600;
  const token = String(result.data.access_token);
  tokenCache.set(cacheKey(creds), { token, expiresAt: Date.now() + expiresIn * 1000 });
  return token;
}

async function getToken(creds: AmazonCreds, forceRefresh = false): Promise<string> {
  if (!forceRefresh) {
    const cached = tokenCache.get(cacheKey(creds));
    if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;
  }
  return fetchToken(creds);
}

/** Teste de autenticação: valida as credenciais no endpoint de token da Creators API. */
export async function testAmazon(creds: AmazonCreds): Promise<{ status: "connected"; message: string }> {
  tokenCache.delete(cacheKey(creds));
  await getToken(creds, true);
  return { status: "connected", message: "Autenticação na Amazon Creators API confirmada." };
}

function validateAffiliateUrl(raw: unknown, partnerTag: string): string {
  if (typeof raw !== "string" || !raw) {
    throw new IntegrationError("AMAZON_NO_LINK", "A Amazon não retornou o link de associado para este produto.");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new IntegrationError("AMAZON_INVALID_LINK", "A Amazon retornou um link inválido.", raw);
  }
  const host = url.hostname.toLowerCase();
  const hostOk = host === "amazon.com.br" || host.endsWith(".amazon.com.br");
  if (url.protocol !== "https:" || !hostOk) {
    throw new IntegrationError("AMAZON_INVALID_LINK", "A Amazon retornou um link fora do marketplace configurado.", raw);
  }
  if (url.searchParams.get("tag") !== partnerTag) {
    throw new IntegrationError("AMAZON_TAG_MISMATCH", "O link retornado pela Amazon não contém o Partner Tag configurado. Conversão não confirmada.");
  }
  return url.toString();
}

function parseAmount(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

export async function convertAmazon(
  creds: AmazonCreds,
  asin: string,
  inputUrl: string,
): Promise<{ url: string; product: ProductInfo }> {
  if (!/^[A-Z0-9]{10}$/.test(asin)) {
    throw new IntegrationError("AMAZON_INVALID_ASIN", "Não foi possível identificar o ASIN deste link da Amazon.");
  }
  const body = {
    itemIds: [asin],
    itemIdType: "ASIN",
    marketplace: creds.marketplace,
    partnerTag: creds.partnerTag,
    resources: [
      "itemInfo.title",
      "images.primary.medium",
      "offersV2.listings.price",
      "offersV2.listings.availability",
      "offersV2.listings.condition",
    ],
  };

  let token = await getToken(creds);
  let result = await httpRequest(
    "amazon",
    API_URL,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "x-marketplace": creds.marketplace,
      },
      body: JSON.stringify(body),
    },
    { timeoutMs: 20_000 },
  );
  if (result.status === 401) {
    token = await getToken(creds, true);
    result = await httpRequest(
      "amazon",
      API_URL,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "x-marketplace": creds.marketplace,
        },
        body: JSON.stringify(body),
      },
      { timeoutMs: 20_000 },
    );
  }

  if (!result.ok) {
    const firstError = result.data?.errors?.[0];
    const detail = firstError ? `${firstError.code ?? "erro"}: ${firstError.message ?? ""}` : `HTTP ${result.status}`;
    if (/AccessDenied|Unauthorized|InvalidClientToken|UnrecognizedClient/i.test(String(detail))) {
      throw new IntegrationError("AMAZON_AUTH", "A Amazon recusou a autenticação. Confira as credenciais no painel.", String(detail), result.status);
    }
    if (/TooManyRequests|Throttl/i.test(String(detail))) {
      throw new IntegrationError("AMAZON_RATE_LIMIT", "A Amazon limitou as requisições por agora. Tente novamente em instantes.", String(detail), result.status);
    }
    throw new IntegrationError("AMAZON_API_ERROR", "A Amazon retornou um erro ao consultar o produto. Tente novamente em instantes.", String(detail), result.status);
  }

  const items = result.data?.itemResults?.items;
  if (!Array.isArray(items) || items.length === 0) {
    const apiError = result.data?.errors?.[0];
    const detail = apiError ? `${apiError.code ?? "erro"}: ${apiError.message ?? ""}` : "Nenhum item retornado";
    throw new IntegrationError(
      "AMAZON_PRODUCT_NOT_FOUND",
      "Produto não encontrado ou não acessível pela Amazon Creators API.",
      String(detail),
    );
  }
  const item = items.find((entry: any) => String(entry?.asin ?? "").toUpperCase() === asin) ?? items[0];
  const affiliateUrl = validateAffiliateUrl(item?.detailPageURL, creds.partnerTag);

  const listings: any[] = Array.isArray(item?.offersV2?.listings) ? item.offersV2.listings : [];
  const listing = listings.find((entry) => entry?.isBuyBoxWinner) ?? listings[0];
  const price = parseAmount(listing?.price?.money?.amount ?? listing?.price?.amount);
  const currency = String(listing?.price?.money?.currency ?? listing?.price?.currency ?? "BRL");
  const imageUrl =
    item?.images?.primary?.medium?.url ?? item?.images?.primary?.large?.url ?? item?.images?.primary?.small?.url ?? null;

  const product: ProductInfo = {
    title: item?.itemInfo?.title?.displayValue ? String(item.itemInfo.title.displayValue).slice(0, 500) : null,
    price,
    originalPrice: null,
    discountPercent: null,
    currency,
    imageUrl: typeof imageUrl === "string" && imageUrl.startsWith("https://") ? imageUrl : null,
    shopName: "Amazon",
  };
  return { url: affiliateUrl, product };
}
