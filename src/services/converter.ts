import { IntegrationError } from "../http";
import { getIntegrationValues, isIntegrationEnabled, isIntegrationReadyForConversion } from "./integrations";
import { logEvent, redact } from "../logger";
import { convertShopee, type ShopeeCreds } from "../marketplaces/shopee";
import { convertAmazon, type AmazonCreds } from "../marketplaces/amazon";
import {
  createMercadoLivreAffiliateLink,
  unwrapMercadoLivreAccountVerification,
  type MercadoLivreAffiliateCreds,
} from "../marketplaces/mercado-livre-affiliate";
import { PLATFORM_LABELS } from "../integrations/catalog";
import { analyzeUrl, extractFirstUrl, parseHttpUrl, resolveShortUrl, type PlatformId, type UrlAnalysis } from "../urls";
import type { ConversionOutcome, ProductInfo } from "../types";
import {
  classifyError,
  findCachedSuccess,
  recordOutcome,
  recordReuse,
  type BaseFields,
  type ConvertOptions,
} from "./conversion-store";

export type { ConvertOptions } from "./conversion-store";

interface PlatformResult {
  url: string;
  product: ProductInfo | null;
  message: string;
}

// Evita chamadas simultâneas para o mesmo produto (ex.: usuário clica duas vezes).
const inflight = new Map<string, Promise<ConversionOutcome>>();

function callPlatform(platform: PlatformId, analysis: UrlAnalysis): Promise<PlatformResult> {
  if (platform === "shopee") {
    const values = getIntegrationValues("shopee");
    const creds: ShopeeCreds = { appId: values.appId ?? "", appSecret: values.appSecret ?? "" };
    return convertShopee(creds, analysis.productUrl, analysis.shopId!, analysis.itemId!).then((result) => ({
      url: result.url,
      product: result.product,
      message: result.trackingConfirmed
        ? "Link de afiliado gerado e confirmado pela API Shopee, com rastreamento verificado no redirecionamento."
        : "Link de afiliado gerado e confirmado pela API Shopee.",
    }));
  }
  if (platform === "amazon") {
    const values = getIntegrationValues("amazon");
    const creds: AmazonCreds = {
      clientId: values.clientId ?? "",
      clientSecret: values.clientSecret ?? "",
      partnerTag: values.partnerTag ?? "",
      credentialVersion: values.credentialVersion ?? "3.1",
      marketplace: values.marketplace ?? "www.amazon.com.br",
    };
    return convertAmazon(creds, analysis.asin!, analysis.productUrl).then((result) => ({
      url: result.url,
      product: result.product,
      message: "Link de associado gerado e confirmado pela Amazon Creators API.",
    }));
  }
  if (platform === "mercado_livre") {
    const values = getIntegrationValues("mercado_livre");
    const creds: MercadoLivreAffiliateCreds = {
      tag: values.affiliateTag ?? "",
      cookiesJson: values.cookiesJson ?? "",
    };
    return createMercadoLivreAffiliateLink(creds, analysis.productUrl).then((url) => ({
      url,
      product: null,
      message: "Link de afiliado gerado pelo programa Mercado Livre Afiliados.",
    }));
  }
  return Promise.reject(new IntegrationError("UNSUPPORTED_PLATFORM", "Conversão automática indisponível para esta plataforma."));
}

/** Identifica a conta dona do link para isolar o cache entre contas diferentes. */
function accountKeyFor(platform: PlatformId): string | null {
  if (platform === "shopee") {
    const values = getIntegrationValues("shopee");
    return `shopee:${values.appId ?? ""}`;
  }
  if (platform === "amazon") {
    const values = getIntegrationValues("amazon");
    return `amazon:${values.partnerTag ?? ""}`;
  }
  if (platform === "mercado_livre") {
    const values = getIntegrationValues("mercado_livre");
    return `mercado_livre:${values.affiliateTag ?? ""}`;
  }
  return null;
}

async function convertWithDedupe(
  platform: PlatformId,
  analysis: UrlAnalysis,
  base: BaseFields,
  options: ConvertOptions,
  startedAt: number,
): Promise<ConversionOutcome> {
  const key = analysis.canonicalKey!;
  const accountKey = base.accountKey ?? accountKeyFor(platform);
  const pending = inflight.get(key);
  if (pending) {
    // Espera a conversão em andamento e tenta reaproveitar o resultado confirmado.
    try {
      await pending;
    } catch {
      // se falhar, tenta a própria conversão
    }
    const cachedAfterWait = findCachedSuccess(platform, key, startedAt, accountKey);
    if (cachedAfterWait) return recordReuse(cachedAfterWait, base, options, startedAt);
  }

  const cached = findCachedSuccess(platform, key, startedAt, accountKey);
  if (cached) return recordReuse(cached, base, options, startedAt);

  const task = (async (): Promise<ConversionOutcome> => {
    try {
      const result = await callPlatform(platform, analysis);
      return recordOutcome(base, options, startedAt, {
        ok: true,
        status: "success",
        errorCode: null,
        message: result.message,
        affiliateUrl: result.url,
        product: result.product,
        reused: false,
      });
    } catch (error) {
      const info = classifyError(error);
      const safeDetail = info.technical ? redact(info.technical).replace(/[\r\n]+/g, " ").slice(0, 120) : "";
      logEvent("warn", "converter", `Falha ao converter: ${info.code}${safeDetail ? ` (${safeDetail})` : ""}`, {
        platform,
        code: info.code,
        detail: info.technical ? redact(info.technical).slice(0, 500) : undefined,
      });
      return recordOutcome(base, options, startedAt, {
        ok: false,
        status: info.status,
        errorCode: info.code,
        message: info.message,
      });
    }
  })();
  inflight.set(key, task);
  try {
    return await task;
  } finally {
    if (inflight.get(key) === task) inflight.delete(key);
  }
}

/**
 * Fluxo principal do Kupora: valida o link, identifica a plataforma, resolve encurtadores conhecidos,
 * reconhece links já afiliados, evita duplicidade, consulta a API e registra o resultado.
 */
export async function convertLink(rawInput: string, options: ConvertOptions): Promise<ConversionOutcome> {
  const startedAt = Date.now();
  const input = String(rawInput ?? "").trim();
  const candidate = extractFirstUrl(input) ?? input;
  const parsedInitial = parseHttpUrl(candidate);
  const base: BaseFields = {
    inputUrl: candidate || input,
    resolvedUrl: null,
    platform: "unknown",
    productId: null,
    canonicalKey: null,
  };

  if (!parsedInitial) {
    return recordOutcome(base, options, startedAt, {
      ok: false,
      status: "invalid",
      errorCode: "INVALID_URL",
      message: "Link inválido. Envie o endereço completo de um produto, começando com https://.",
    });
  }

  let analysis = analyzeUrl(parsedInitial);

  // Resolve encurtadores conhecidos (exceto links que já são de afiliado, que são preservados).
  if (analysis.isShortener && !analysis.alreadyAffiliate) {
    try {
      const finalUrl = await resolveShortUrl(parsedInitial.toString());
      const parsedFinal = parseHttpUrl(finalUrl);
      if (!parsedFinal) throw new IntegrationError("SHORT_LINK_INVALID", "O link encurtado não levou a um endereço válido.");
      // O meli.la pode cair em /gz/account-verification?go=<destino>; usa o destino real antes de analisar.
      const unwrappedFinal = parseHttpUrl(unwrapMercadoLivreAccountVerification(parsedFinal.toString())) ?? parsedFinal;
      analysis = analyzeUrl(unwrappedFinal);
      base.resolvedUrl = unwrappedFinal.toString();
    } catch (error) {
      const info = classifyError(error);
      return recordOutcome(base, options, startedAt, {
        ok: false,
        status: info.status,
        errorCode: info.code,
        message: info.message,
      });
    }
  }

  base.platform = analysis.platform;
  base.productId = analysis.productId;
  base.canonicalKey = analysis.canonicalKey;
  base.accountKey = analysis.platform === "unknown" ? null : accountKeyFor(analysis.platform);

  if (analysis.platform === "unknown") {
    return recordOutcome(base, options, startedAt, {
      ok: false,
      status: "unsupported",
      errorCode: "UNKNOWN_PLATFORM",
      message: "Plataforma não reconhecida. Envie um link da Shopee, Amazon, Mercado Livre ou Magalu.",
    });
  }

  const label = PLATFORM_LABELS[analysis.platform];

  // Reconhece links que já são de afiliado e não os altera.
  if (analysis.alreadyAffiliate) {
    return recordOutcome(base, options, startedAt, {
      ok: true,
      status: "already_affiliate",
      errorCode: "ALREADY_AFFILIATE",
      message: analysis.affiliateReason ?? "Este link já é um link de afiliado. Ele foi mantido sem alterações.",
      affiliateUrl: analysis.productUrl,
      product: null,
      reused: false,
    });
  }

  if (analysis.platform === "magalu") {
    if (!isIntegrationEnabled("magalu")) {
      return recordOutcome(base, options, startedAt, {
        ok: false,
        status: "unavailable",
        errorCode: "INTEGRATION_DISABLED",
        message: "A integração do Magalu está temporariamente desativada.",
      });
    }
    return recordOutcome(base, options, startedAt, {
      ok: false,
      status: "unavailable",
      errorCode: "MAGALU_NO_PUBLIC_API",
      message:
        "Conversão automática indisponível para Magalu: o programa não oferece API pública de afiliados. Links de vitrine já afiliados são reconhecidos; links comuns do site não são convertidos.",
    });
  }

  // Shopee e Amazon exigem a identificação do produto.
  if (!analysis.canonicalKey && (analysis.platform === "shopee" || analysis.platform === "amazon")) {
    return recordOutcome(base, options, startedAt, {
      ok: false,
      status: "invalid",
      errorCode: analysis.platform === "shopee" ? "SHOPEE_PRODUCT_ID_MISSING" : "AMAZON_ASIN_MISSING",
      message:
        analysis.platform === "shopee"
          ? "Não consegui identificar o produto neste link da Shopee. Envie o link completo de um produto."
          : "Não consegui identificar o ASIN neste link da Amazon. Envie o link completo de um produto.",
    });
  }

  if (!isIntegrationEnabled(analysis.platform)) {
    return recordOutcome(base, options, startedAt, {
      ok: false,
      status: "unavailable",
      errorCode: "INTEGRATION_DISABLED",
      message: `${label} está temporariamente desativada.`,
    });
  }

  if (!isIntegrationReadyForConversion(analysis.platform)) {
    return recordOutcome(base, options, startedAt, {
      ok: false,
      status: "not_configured",
      errorCode: "INTEGRATION_NOT_CONFIGURED",
      message:
        analysis.platform === "mercado_livre"
          ? "Mercado Livre ainda não está configurado. Configure ML_AFFILIATE_TAG e ML_AFFILIATE_COOKIES_JSON no Render."
          : `${label} ainda não está configurada.`,
    });
  }

  return convertWithDedupe(analysis.platform, analysis, base, options, startedAt);
}
