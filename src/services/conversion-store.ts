import { getDb, nowIso } from "../db";
import { IntegrationError } from "../http";
import { logEvent, redact } from "../logger";
import { PLATFORM_LABELS } from "../integrations/catalog";
import { getRuntimeSettings } from "../settings";
import type { PlatformId } from "../urls";
import type { ConversionOutcome, ConversionStatus, ProductInfo } from "../types";

export type Source = "telegram" | "painel" | "api";

export interface ConvertOptions {
  source: Source;
  telegramUserId?: string | null;
  chatId?: string | null;
}

export interface BaseFields {
  inputUrl: string;
  resolvedUrl: string | null;
  platform: PlatformId | "unknown";
  productId: string | null;
  canonicalKey: string | null;
  /** Identifica a conta/marketplace dona do link (ex.: shopee:<appId>). Evita reutilizar link de outra conta. */
  accountKey?: string | null;
}

function cleanText(value: unknown, max = 500): string {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max);
}

export function recordOutcome(
  base: BaseFields,
  options: ConvertOptions,
  startedAt: number,
  data: {
    ok: boolean;
    status: ConversionStatus;
    errorCode?: string | null;
    message: string;
    affiliateUrl?: string | null;
    product?: ProductInfo | null;
    reused?: boolean;
    dedupedFrom?: number | null;
  },
): ConversionOutcome {
  const latencyMs = Math.max(0, Date.now() - startedAt);
  const product = data.product ?? null;
  const message = redact(cleanText(data.message, 1000));
  const result = getDb()
    .query(
      `INSERT INTO conversions
        (created_at, source, telegram_user_id, chat_id, platform, status, error_code, input_url, resolved_url,
         canonical_key, product_id, affiliate_url, product_title, price, original_price, discount_percent,
         currency, image_url, shop_name, reused, deduped_from, latency_ms, message, account_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      nowIso(),
      options.source,
      options.telegramUserId ? String(options.telegramUserId) : null,
      options.chatId ? String(options.chatId) : null,
      base.platform,
      data.status,
      data.errorCode ?? null,
      cleanText(base.inputUrl, 4096),
      base.resolvedUrl ? cleanText(base.resolvedUrl, 4096) : null,
      base.canonicalKey ?? null,
      base.productId ?? null,
      data.affiliateUrl ?? null,
      product?.title ? cleanText(product.title, 500) : null,
      product?.price ?? null,
      product?.originalPrice ?? null,
      product?.discountPercent ?? null,
      product?.currency ?? null,
      product?.imageUrl ?? null,
      product?.shopName ? cleanText(product.shopName, 200) : null,
      data.reused ? 1 : 0,
      data.dedupedFrom ?? null,
      latencyMs,
      message,
      base.accountKey ?? null,
    );
  const id = Number(result.lastInsertRowid);

  if (options.telegramUserId) {
    getDb()
      .query(
        `UPDATE telegram_users
           SET requests = requests + 1,
               conversions = conversions + CASE WHEN ? THEN 1 ELSE 0 END
         WHERE telegram_id = ?`,
      )
      .run(data.status === "success" ? 1 : 0, String(options.telegramUserId));
  }

  const level = data.status === "error" ? "warn" : "info";
  logEvent(level, "converter", `${PLATFORM_LABELS[base.platform]} | ${data.status} | ${data.errorCode ?? "-"}`, {
    platform: base.platform,
    status: data.status,
    source: options.source,
    reused: Boolean(data.reused),
    latencyMs,
  });

  return {
    id,
    ok: data.ok,
    status: data.status,
    platform: base.platform,
    message,
    errorCode: data.errorCode ?? null,
    inputUrl: base.inputUrl,
    resolvedUrl: base.resolvedUrl,
    affiliateUrl: data.affiliateUrl ?? null,
    product,
    productId: base.productId ?? null,
    canonicalKey: base.canonicalKey ?? null,
    reused: Boolean(data.reused),
    dedupedFrom: data.dedupedFrom ?? null,
    latencyMs,
  };
}

export function findCachedSuccess(
  platform: PlatformId,
  canonicalKey: string,
  startedAt: number,
  accountKey?: string | null,
): any | null {
  const hours = getRuntimeSettings().dedupeHours;
  const since = new Date(startedAt - hours * 3600_000).toISOString();
  if (accountKey) {
    // Só reaproveita links gerados pela mesma conta. Registros antigos sem conta salva continuam aceitos.
    const row = getDb()
      .query(
        `SELECT * FROM conversions
          WHERE platform = ? AND canonical_key = ? AND status = 'success' AND reused = 0
            AND affiliate_url IS NOT NULL AND created_at >= ?
            AND (account_key IS NULL OR account_key = ?)
          ORDER BY id DESC LIMIT 1`,
      )
      .get(platform, canonicalKey, since, accountKey);
    return row ?? null;
  }
  const row = getDb()
    .query(
      `SELECT * FROM conversions
        WHERE platform = ? AND canonical_key = ? AND status = 'success' AND reused = 0
          AND affiliate_url IS NOT NULL AND created_at >= ?
        ORDER BY id DESC LIMIT 1`,
    )
    .get(platform, canonicalKey, since);
  return row ?? null;
}

function productFromRow(row: any): ProductInfo {
  return {
    title: row.product_title ?? null,
    price: row.price !== null && row.price !== undefined ? Number(row.price) : null,
    originalPrice: row.original_price !== null && row.original_price !== undefined ? Number(row.original_price) : null,
    discountPercent: row.discount_percent !== null && row.discount_percent !== undefined ? Number(row.discount_percent) : null,
    currency: row.currency || "BRL",
    imageUrl: row.image_url ?? null,
    shopName: row.shop_name ?? null,
  };
}

export function recordReuse(row: any, base: BaseFields, options: ConvertOptions, startedAt: number): ConversionOutcome {
  return recordOutcome(base, options, startedAt, {
    ok: true,
    status: "success",
    errorCode: null,
    message: "Link válido reaproveitado de uma conversão recente do mesmo produto.",
    affiliateUrl: row.affiliate_url,
    product: productFromRow(row),
    reused: true,
    dedupedFrom: Number(row.id),
  });
}

export function classifyError(error: unknown): { status: ConversionStatus; code: string; message: string; technical?: string } {
  if (error instanceof IntegrationError) {
    let status: ConversionStatus = "error";
    if (
      error.code === "SHOPEE_PRODUCT_NOT_FOUND" ||
      error.code === "AMAZON_PRODUCT_NOT_FOUND" ||
      error.code === "ML_AFFILIATE_PRODUCT_UNAVAILABLE"
    ) {
      status = "not_found";
    }
    else if (error.code === "SHOPEE_INVALID_URL" || error.code === "AMAZON_INVALID_ASIN") status = "invalid";
    else if (error.code.includes("NOT_CONFIGURED") || error.code === "ML_AFFILIATE_AUTH") status = "not_configured";
    return { status, code: error.code, message: error.userMessage, technical: error.message };
  }
  return {
    status: "error",
    code: "INTERNAL_ERROR",
    message: "Não foi possível converter este link agora. Tente novamente em instantes.",
    technical: error instanceof Error ? error.message : String(error),
  };
}
