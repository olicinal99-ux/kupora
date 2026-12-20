import { MercadoLivreProvider } from "@afilimax/mercado-livre-provider";
import { IntegrationError, withProviderLimit } from "../http";
import { cleanHostname, parseHttpUrl, resolveShortUrl } from "../urls";

export interface MercadoLivreAffiliateCreds {
  tag: string;
  cookiesJson: string;
}

export interface AffiliateCookie {
  name: string;
  value: string;
}

export interface AffiliateProviderLike {
  createAffiliateUrl(url: string): Promise<string>;
}

export interface MercadoLivreAffiliateOptions {
  providerFactory?: (options: { tag: string; cookies: AffiliateCookie[] }) => AffiliateProviderLike;
  resolveShort?: (url: string) => Promise<string>;
  timeoutMs?: number;
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function isMercadoLivreHost(host: string): boolean {
  return (
    hostMatches(host, "mercadolivre.com.br") ||
    hostMatches(host, "mercadolivre.com") ||
    hostMatches(host, "mercadolibre.com.br") ||
    hostMatches(host, "mercadolibre.com")
  );
}

/** Valida o formato da tag. Nunca inclui cookies ou credenciais na mensagem. */
export function validateAffiliateTag(rawTag: string): string {
  const tag = String(rawTag ?? "").trim();
  if (!tag) {
    throw new IntegrationError(
      "ML_AFFILIATE_NOT_CONFIGURED",
      "Mercado Livre ainda não está configurado. Configure ML_AFFILIATE_TAG e ML_AFFILIATE_COOKIES_JSON no Render.",
    );
  }
  if (tag.length > 100 || /[\s\u0000-\u001f\u007f]/.test(tag)) {
    throw new IntegrationError(
      "ML_AFFILIATE_INVALID_TAG",
      "A tag de afiliado do Mercado Livre é inválida. Confira ML_AFFILIATE_TAG no Render.",
    );
  }
  return tag;
}

/** Lê a lista JSON de cookies da sessão. Só guarda name/value e nunca expõe os valores em erros. */
export function parseAffiliateCookies(rawJson: string): AffiliateCookie[] {
  const raw = String(rawJson ?? "").trim();
  if (!raw) {
    throw new IntegrationError(
      "ML_AFFILIATE_NOT_CONFIGURED",
      "Mercado Livre ainda não está configurado. Configure ML_AFFILIATE_TAG e ML_AFFILIATE_COOKIES_JSON no Render.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new IntegrationError(
      "ML_AFFILIATE_INVALID_COOKIES",
      "Os cookies do Mercado Livre Afiliados estão em formato inválido. Use uma lista JSON de cookies com name e value em ML_AFFILIATE_COOKIES_JSON.",
    );
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as any).cookies)
      ? (parsed as any).cookies
      : null;
  if (!list) {
    throw new IntegrationError(
      "ML_AFFILIATE_INVALID_COOKIES",
      "Os cookies do Mercado Livre Afiliados estão em formato inválido. Use uma lista JSON de cookies com name e value em ML_AFFILIATE_COOKIES_JSON.",
    );
  }
  if (list.length === 0) {
    throw new IntegrationError(
      "ML_AFFILIATE_NOT_CONFIGURED",
      "Mercado Livre ainda não está configurado. Configure ML_AFFILIATE_TAG e ML_AFFILIATE_COOKIES_JSON no Render.",
    );
  }
  const cookies: AffiliateCookie[] = [];
  const seen = new Set<string>();
  for (const item of list.slice(0, 300)) {
    if (!item || typeof item !== "object") continue;
    const name = typeof (item as any).name === "string" ? (item as any).name.trim() : "";
    const value = typeof (item as any).value === "string" ? (item as any).value : "";
    if (!name || !value) continue;
    if (name.length > 256 || value.length > 8192) continue;
    if (/[\r\n;]/.test(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    cookies.push({ name, value });
  }
  if (!cookies.length) {
    throw new IntegrationError(
      "ML_AFFILIATE_INVALID_COOKIES",
      "Nenhum cookie válido foi encontrado no Mercado Livre Afiliados. Exporte os cookies da sua sessão e atualize ML_AFFILIATE_COOKIES_JSON no Render.",
    );
  }
  return cookies;
}

/** Se a URL for a página de verificação de conta do Mercado Livre, devolve o destino real do parâmetro go. */
export function unwrapAccountVerification(url: URL): URL | null {
  if (!isMercadoLivreHost(cleanHostname(url.hostname))) return null;
  if (!/account-verification/i.test(url.pathname)) return null;
  const target = url.searchParams.get("go");
  if (!target) return null;
  const parsedTarget = parseHttpUrl(target);
  if (!parsedTarget) return null;
  const host = cleanHostname(parsedTarget.hostname);
  if (!isMercadoLivreHost(host) || hostMatches(host, "meli.la")) return null;
  return parsedTarget;
}

/** Devolve o destino real quando o link cai em /gz/account-verification?go=...; senão devolve a URL original. */
export function unwrapMercadoLivreAccountVerification(rawUrl: string): string {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) return rawUrl;
  const unwrapped = unwrapAccountVerification(parsed);
  return unwrapped ? unwrapped.toString() : rawUrl;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new IntegrationError(
          "ML_AFFILIATE_TIMEOUT",
          "O Mercado Livre não respondeu a tempo. Tente novamente daqui a pouco.",
        ),
      );
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Converte erros do provider em erros seguros, sem vazar corpo da resposta ou cookies. */
function classifyProviderError(error: unknown): IntegrationError {
  if (error instanceof IntegrationError) return error;
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/must be active|status:\s*closed|article.*closed|not active/i.test(message)) {
    return new IntegrationError(
      "ML_AFFILIATE_PRODUCT_UNAVAILABLE",
      "Este produto está encerrado ou indisponível no Mercado Livre. Envie o link de outro produto ativo.",
    );
  }
  if (/missing affiliate link/i.test(message)) {
    return new IntegrationError(
      "ML_AFFILIATE_INVALID_RESULT",
      "O Mercado Livre não retornou um link de afiliado válido. Nenhum link foi gerado; tente novamente.",
    );
  }
  const statusMatch = message.match(/affiliate URL:\s*(\d{3})\b/i);
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  if (status === 401 || status === 403 || /unauthori[sz]ed|forbidden|login|sess[aã]o|csrf/i.test(message)) {
    return new IntegrationError(
      "ML_AFFILIATE_AUTH",
      "A autenticação do Mercado Livre Afiliados expirou ou foi recusada. Renove os cookies da sua conta no Render (ML_AFFILIATE_COOKIES_JSON) e tente novamente.",
      status ? `HTTP ${status}` : "ML_AFFILIATE_AUTH",
    );
  }
  if (status === 429) {
    return new IntegrationError(
      "ML_AFFILIATE_RATE_LIMIT",
      "O Mercado Livre limitou as requisições agora. Tente novamente daqui a pouco.",
      "HTTP 429",
    );
  }
  if (error instanceof TypeError) {
    return new IntegrationError(
      "ML_AFFILIATE_UNAVAILABLE",
      "O Mercado Livre parece indisponível agora. Tente novamente daqui a pouco.",
      error.message,
    );
  }
  return new IntegrationError(
    "ML_AFFILIATE_FAILED",
    "Não consegui gerar o link de afiliado do Mercado Livre agora. Se o problema continuar, renove os cookies da sua conta no Render e tente novamente.",
    status ? `HTTP ${status}` : "ML_AFFILIATE_FAILED",
  );
}

/**
 * Fluxo isolado do Mercado Livre Afiliados.
 * Usa a tag e os cookies da própria conta para gerar um link curto de afiliado.
 * Nunca devolve o link original como se fosse afiliado.
 */
export async function createMercadoLivreAffiliateLink(
  creds: MercadoLivreAffiliateCreds,
  rawUrl: string,
  options: MercadoLivreAffiliateOptions = {},
): Promise<string> {
  const tag = validateAffiliateTag(creds.tag);
  const cookies = parseAffiliateCookies(creds.cookiesJson);

  const parsedInput = parseHttpUrl(rawUrl);
  if (!parsedInput) {
    throw new IntegrationError("ML_AFFILIATE_INVALID_URL", "Envie o link completo de um produto do Mercado Livre.");
  }
  let inputHost = cleanHostname(parsedInput.hostname);
  if (!hostMatches(inputHost, "meli.la") && !isMercadoLivreHost(inputHost)) {
    throw new IntegrationError("ML_AFFILIATE_INVALID_URL", "Envie o link completo de um produto do Mercado Livre.");
  }

  let productUrl = parsedInput.toString();
  // Links meli.la são resolvidos aqui, com validação de cada salto contra endereços internos (SSRF).
  if (hostMatches(inputHost, "meli.la")) {
    const resolve = options.resolveShort ?? resolveShortUrl;
    let expanded: string;
    try {
      expanded = await resolve(productUrl);
    } catch (error) {
      if (error instanceof IntegrationError) throw error;
      throw new IntegrationError(
        "ML_AFFILIATE_SHORT_LINK",
        "Não foi possível abrir o link curto do Mercado Livre. Envie o link completo do produto.",
      );
    }
    const parsedExpanded = parseHttpUrl(expanded);
    if (!parsedExpanded) {
      throw new IntegrationError(
        "ML_AFFILIATE_SHORT_LINK",
        "O link curto do Mercado Livre não levou a um endereço válido. Envie o link completo do produto.",
      );
    }
    // O meli.la pode cair em /gz/account-verification?go=<destino>. Usa o destino real do parâmetro go.
    const unwrapped = unwrapAccountVerification(parsedExpanded) ?? parsedExpanded;
    inputHost = cleanHostname(unwrapped.hostname);
    if (!isMercadoLivreHost(inputHost) || hostMatches(inputHost, "meli.la")) {
      throw new IntegrationError(
        "ML_AFFILIATE_SHORT_LINK",
        "O link curto do Mercado Livre não levou a uma página de produto. Envie o link completo do produto.",
      );
    }
    productUrl = unwrapped.toString();
  }

  const factory =
    options.providerFactory ??
    ((providerOptions: { tag: string; cookies: AffiliateCookie[] }) => new MercadoLivreProvider(providerOptions));
  const provider = factory({ tag, cookies });
  const timeoutMs = options.timeoutMs ?? 25_000;

  let affiliateUrl: string;
  try {
    affiliateUrl = await withProviderLimit("ml_affiliate", () =>
      withTimeout(provider.createAffiliateUrl(productUrl), timeoutMs),
    );
  } catch (error) {
    throw classifyProviderError(error);
  }

  // Valida que o retorno é um link curto/afiliado https do Mercado Livre e diferente do link original.
  const parsedResult = typeof affiliateUrl === "string" ? parseHttpUrl(affiliateUrl.trim()) : null;
  if (!parsedResult) {
    throw new IntegrationError(
      "ML_AFFILIATE_INVALID_RESULT",
      "O Mercado Livre não retornou um link de afiliado válido. Nenhum link foi gerado; tente novamente.",
    );
  }
  const resultHost = cleanHostname(parsedResult.hostname);
  if (!hostMatches(resultHost, "meli.la") && !isMercadoLivreHost(resultHost)) {
    throw new IntegrationError(
      "ML_AFFILIATE_INVALID_RESULT",
      "O Mercado Livre não retornou um link de afiliado válido. Nenhum link foi gerado; tente novamente.",
    );
  }
  if (parsedResult.protocol !== "https:" || parsedResult.toString() === productUrl || parsedResult.toString() === parsedInput.toString()) {
    throw new IntegrationError(
      "ML_AFFILIATE_INVALID_RESULT",
      "O Mercado Livre não retornou um link de afiliado válido. Nenhum link foi gerado; tente novamente.",
    );
  }
  return parsedResult.toString();
}

/** Verifica a configuração local (tag e cookies) sem chamar o Mercado Livre e sem expor segredos. */
export function testMercadoLivreAffiliateConfig(creds: MercadoLivreAffiliateCreds): { status: "limited"; message: string } {
  const tag = validateAffiliateTag(creds.tag);
  const cookies = parseAffiliateCookies(creds.cookiesJson);
  return {
    status: "limited",
    message: `Tag de afiliado e ${cookies.length} cookie(s) do Mercado Livre Afiliados configurados. A sessão só é confirmada quando um link real é gerado (use /link).`,
  };
}
