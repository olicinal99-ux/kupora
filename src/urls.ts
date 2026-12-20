import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { IntegrationError, withProviderLimit } from "./http";

export type PlatformId = "mercado_livre" | "shopee" | "amazon" | "magalu";
export interface UrlAnalysis {
  platform: PlatformId | "unknown";
  canonicalKey: string | null;
  productId: string | null;
  productUrl: string;
  alreadyAffiliate: boolean;
  affiliateReason: string | null;
  isShortener: boolean;
  shopId?: string;
  itemId?: string;
  asin?: string;
}

const PLATFORM_HOSTS: Record<PlatformId, string[]> = {
  mercado_livre: [
    "mercadolivre.com.br",
    "mercadolivre.com",
    "mercadolibre.com",
    "mercadolibre.com.br",
    "mercadolibre.com.ar",
    "mercadolibre.com.mx",
    "meli.la",
  ],
  shopee: ["shopee.com.br", "shopee.com", "shope.ee", "shp.ee"],
  amazon: ["amazon.com.br", "amzn.to", "amzn.eu", "a.co"],
  magalu: [
    "magazineluiza.com.br",
    "magalu.com",
    "magazinevoce.com.br",
    "magazinevoce.com",
    "magazineluiza.onelink.me",
    "p.magalu.com",
  ],
};

// Encurtadores conhecidos: precisam ser resolvidos antes de decidir se o link é de afiliado.
// Na Shopee, br.shp.ee/shp.ee são links de compartilhamento; só o destino final revela rastreamento.
const SHORTENER_HOSTS = new Set(["meli.la", "amzn.to", "amzn.eu", "a.co", "magazineluiza.onelink.me", "shope.ee", "shp.ee"]);
// Apenas s.shopee.com.br é o domínio curto gerado pela API de afiliados da Shopee.
const SHOPEE_AFFILIATE_SHORT_HOSTS = new Set(["s.shopee.com.br"]);

export function cleanHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function isShortenerHost(host: string): boolean {
  return [...SHORTENER_HOSTS].some((domain) => hostMatches(host, domain));
}

export function parseHttpUrl(raw: string): URL | null {
  const value = String(raw ?? "").trim();
  if (!value || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    if (!url.hostname.includes(".")) return null;
    const host = cleanHostname(url.hostname);
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
    if (isIP(host) && isPrivateAddress(host)) return null;
    return url;
  } catch {
    return null;
  }
}

function trimTrailingPunctuation(value: string): string {
  let out = value;
  while (/[.,;:!?)\]}>'"]$/.test(out)) out = out.slice(0, -1);
  return out;
}

export interface ExtractedUrl {
  /** Texto como apareceu na mensagem (sem pontuação final). */
  raw: string;
  /** URL absoluta com esquema. */
  url: string;
  /** URL normalizada, usada para agrupar repetições do mesmo endereço. */
  normalized: string;
  start: number;
  end: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Extrai todos os links de uma mensagem, em qualquer posição do texto.
 * Aceita URL completa (http/https) ou domínio conhecido sem esquema.
 * Ignora descrições, preços, emojis e hashtags ao redor do link.
 */
export function extractUrls(text: string): ExtractedUrl[] {
  const raw = String(text ?? "");
  if (!raw) return [];
  const found: ExtractedUrl[] = [];
  const masked = raw.split("");

  const addCandidate = (start: number, end: number, candidate: string, hasScheme: boolean) => {
    const trimmed = trimTrailingPunctuation(candidate);
    if (!trimmed) return;
    const withSchemeUrl = hasScheme ? trimmed : `https://${trimmed}`;
    const parsed = parseHttpUrl(withSchemeUrl);
    if (!parsed) return;
    found.push({
      raw: trimmed,
      url: parsed.toString(),
      normalized: parsed.toString(),
      start,
      end: start + trimmed.length,
    });
  };

  // 1) URLs completas com esquema, em qualquer posição.
  const schemeRe = /https?:\/\/[^\s<>"']+/gi;
  let match: RegExpExecArray | null;
  while ((match = schemeRe.exec(raw)) !== null) {
    const candidate = match[0];
    const start = match.index;
    addCandidate(start, start + candidate.length, candidate, true);
    for (let i = start; i < start + candidate.length; i++) masked[i] = " ";
  }

  // 2) Domínios conhecidos sem esquema (ex.: shopee.com.br/product/1/2).
  const domains = Object.values(PLATFORM_HOSTS)
    .flat()
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  const maskedText = masked.join("");
  const bareRe = new RegExp(
    `(?:^|[^\\w@.\\-/])((?:[a-z0-9-]+\\.)*(?:${domains.join("|")})(?:\\/[^\\s<>"']*)?)`,
    "gi",
  );
  while ((match = bareRe.exec(maskedText)) !== null) {
    const candidate = match[1];
    const start = match.index + (match[0].length - candidate.length);
    addCandidate(start, start + candidate.length, candidate, false);
  }

  found.sort((a, b) => a.start - b.start || a.end - b.end);
  return found;
}

/** Extrai o primeiro link de uma mensagem. Aceita URL completa ou domínio conhecido sem https://. */
export function extractFirstUrl(text: string): string | null {
  const first = extractUrls(text)[0];
  return first ? first.url : null;
}

export function analyzeUrl(input: string | URL): UrlAnalysis {
  const url = typeof input === "string" ? new URL(input) : new URL(input.toString());
  url.hash = "";
  const host = cleanHostname(url.hostname);
  const productUrl = url.toString();

  let platform: PlatformId | "unknown" = "unknown";
  for (const [id, domains] of Object.entries(PLATFORM_HOSTS) as Array<[PlatformId, string[]]>) {
    if (domains.some((domain) => hostMatches(host, domain))) {
      platform = id;
      break;
    }
  }

  const base: UrlAnalysis = {
    platform,
    canonicalKey: null,
    productId: null,
    productUrl,
    alreadyAffiliate: false,
    affiliateReason: null,
    isShortener: false,
  };

  if (platform === "unknown") return base;

  if (platform === "shopee") {
    const shopeeShort = SHOPEE_AFFILIATE_SHORT_HOSTS.has(host);
    const utmMedium = (url.searchParams.get("utm_medium") ?? "").toLowerCase();
    const utmSource = (url.searchParams.get("utm_source") ?? "").toLowerCase();
    if (shopeeShort || url.searchParams.has("mmp_pid") || utmMedium === "affiliates" || utmSource.startsWith("an_")) {
      base.alreadyAffiliate = true;
      base.affiliateReason = "Link já possui rastreamento de afiliado da Shopee.";
    }
    const path = decodeURIComponent(url.pathname);
    let match = path.match(/\/product\/(\d+)\/(\d+)/i);
    if (!match) match = path.match(/-i\.(\d+)\.(\d+)/i);
    if (match) {
      base.shopId = match[1];
      base.itemId = match[2];
      base.productId = match[2];
      base.canonicalKey = `shopee:${match[1]}:${match[2]}`;
    }
    base.isShortener = isShortenerHost(host) && !base.alreadyAffiliate;
    return base;
  }

  if (platform === "amazon") {
    if (url.searchParams.has("tag")) {
      base.alreadyAffiliate = true;
      base.affiliateReason = "Link já contém uma tag de associado da Amazon.";
    }
    let asin: string | null = null;
    const path = url.pathname;
    const patterns = [
      /\/(?:dp|gp\/product|gp\/aw\/d|gp\/offer-listing|exec\/obidos\/asin)\/([A-Z0-9]{10})(?:[/?]|$)/i,
      /\/((?:B[0-9]|\d{2})[A-Z0-9]{8})(?:\/ref=|\/|\?|$)/i,
    ];
    for (const pattern of patterns) {
      const match = path.match(pattern);
      if (match) {
        asin = match[1].toUpperCase();
        break;
      }
    }
    if (!asin) {
      const queryAsin = url.searchParams.get("asin") ?? url.searchParams.get("ASIN");
      if (queryAsin && /^[A-Z0-9]{10}$/i.test(queryAsin)) asin = queryAsin.toUpperCase();
    }
    if (asin) {
      base.asin = asin;
      base.productId = asin;
      base.canonicalKey = `amazon:${asin}`;
    }
    base.isShortener = isShortenerHost(host);
    return base;
  }

  if (platform === "mercado_livre") {
    const path = decodeURIComponent(url.pathname);
    const match = path.match(/(ML[A-Z])-?(\d{6,})/i);
    if (match) {
      const id = `${match[1].toUpperCase()}${match[2]}`;
      base.productId = id;
      base.canonicalKey = `ml:${id}`;
    } else {
      base.canonicalKey = `ml:url:${host}${path.replace(/\/+$/, "") || "/"}`;
    }
    base.isShortener = isShortenerHost(host);
    return base;
  }

  // Magalu
  const magaluPath = url.pathname.replace(/\/+$/, "") || "/";
  if (host === "magazinevoce.com.br" || host.endsWith(".magazinevoce.com.br") || host === "magazineluiza.onelink.me" || url.searchParams.has("promoter_id")) {
    base.alreadyAffiliate = true;
    base.affiliateReason = "Link já pertence a uma loja/divulgação de afiliado do Magalu.";
  }
  base.canonicalKey = `magalu:${host}${magaluPath}`;
  base.isShortener = isShortenerHost(host) && !base.alreadyAffiliate;
  return base;
}

function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const p = address.split(".").map(Number);
    return (
      p[0] === 0 ||
      p[0] === 10 ||
      p[0] === 127 ||
      (p[0] === 169 && p[1] === 254) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) ||
      (p[0] === 100 && p[1] >= 64 && p[1] <= 127)
    );
  }
  if (version === 6) {
    const addr = address.toLowerCase().split("%")[0];
    if (addr === "::" || addr === "::1") return true;
    const mappedV4 = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedV4) return isPrivateAddress(mappedV4[1]);
    const mappedHex = addr.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return addr.startsWith("fc") || addr.startsWith("fd") || addr.startsWith("fe8") || addr.startsWith("fe9") || addr.startsWith("fea") || addr.startsWith("feb");
  }
  return true;
}

async function assertPublicHost(hostname: string): Promise<void> {
  const host = hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new IntegrationError("SHORT_LINK_BLOCKED", "O link encurtado aponta para um endereço não permitido.");
  }
  if (isIP(host)) {
    if (isPrivateAddress(host)) {
      throw new IntegrationError("SHORT_LINK_BLOCKED", "O link encurtado aponta para um endereço não permitido.");
    }
    return;
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new IntegrationError("SHORT_LINK_UNRESOLVED", "Não foi possível resolver o endereço do link encurtado.");
  }
  if (!addresses.length || addresses.some((item) => isPrivateAddress(item.address))) {
    throw new IntegrationError("SHORT_LINK_BLOCKED", "O link encurtado aponta para um endereço não permitido.");
  }
}

/**
 * Resolve redirecionamentos de encurtadores conhecidos, validando cada salto contra SSRF.
 * Retorna a URL final (mesmo que não haja redirecionamento).
 */
export async function resolveShortUrl(startUrl: string): Promise<string> {
  return withProviderLimit("redirect", async () => {
    let current = new URL(startUrl);
    for (let hop = 0; hop < 5; hop++) {
      await assertPublicHost(current.hostname);
      let response: Response;
      try {
        response = await fetch(current.toString(), {
          method: "GET",
          redirect: "manual",
          headers: { "User-Agent": "KuporaLinkBot/1.0 (+conversor de links)", Accept: "text/html,*/*;q=0.8" },
          signal: AbortSignal.timeout(8_000),
        });
      } catch (error) {
        throw new IntegrationError(
          "SHORT_LINK_UNRESOLVED",
          "Não foi possível abrir o link encurtado. Envie o link completo do produto.",
          error instanceof Error ? error.message : String(error),
        );
      }
      try {
        await response.body?.cancel();
      } catch {
        // ignora
      }
      const location = response.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new IntegrationError("SHORT_LINK_INVALID", "O link encurtado retornou um redirecionamento inválido.");
        }
        if (next.protocol !== "http:" && next.protocol !== "https:") {
          throw new IntegrationError("SHORT_LINK_INVALID", "O link encurtado retornou um redirecionamento inválido.");
        }
        current = next;
        continue;
      }
      return current.toString();
    }
    throw new IntegrationError("SHORT_LINK_LOOP", "O link encurtado tem redirecionamentos demais.");
  });
}
