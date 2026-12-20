import { getDb } from "../db";
import { TZ } from "../config";
import { PLATFORM_LABELS } from "../integrations/catalog";
import type { PlatformId } from "../urls";

export const STATUS_LABELS: Record<string, string> = {
  success: "Convertido",
  already_affiliate: "Já afiliado",
  unavailable: "Indisponível",
  unsupported: "Não suportado",
  not_configured: "Não configurado",
  not_found: "Não encontrado",
  invalid: "Link inválido",
  error: "Erro",
};

const PLATFORMS_ALL: Array<PlatformId | "unknown"> = ["shopee", "amazon", "mercado_livre", "magalu", "unknown"];

const dayFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });

function clampDays(days: unknown): number {
  const value = Number(days);
  if (!Number.isFinite(value)) return 30;
  return Math.min(3650, Math.max(1, Math.round(value)));
}

export function periodStartIso(days: number, now = new Date()): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

function emptyBucket() {
  return {
    requests: 0,
    success: 0,
    uniqueSuccess: 0,
    reused: 0,
    alreadyAffiliate: 0,
    failed: 0,
    error: 0,
    notFound: 0,
    invalid: 0,
    unavailable: 0,
    notConfigured: 0,
    unsupported: 0,
  };
}

type Bucket = ReturnType<typeof emptyBucket>;

function addRow(bucket: Bucket, row: any): void {
  bucket.requests += 1;
  switch (row.status) {
    case "success":
      bucket.success += 1;
      if (row.reused) bucket.reused += 1;
      else bucket.uniqueSuccess += 1;
      break;
    case "already_affiliate":
      bucket.alreadyAffiliate += 1;
      break;
    case "not_found":
      bucket.notFound += 1;
      bucket.failed += 1;
      break;
    case "invalid":
      bucket.invalid += 1;
      bucket.failed += 1;
      break;
    case "error":
      bucket.error += 1;
      bucket.failed += 1;
      break;
    case "not_configured":
      bucket.notConfigured += 1;
      bucket.unavailable += 1;
      break;
    case "unavailable":
      bucket.unavailable += 1;
      break;
    case "unsupported":
      bucket.unsupported += 1;
      break;
    default:
      break;
  }
}

function rate(bucket: Bucket): number | null {
  const attempted = bucket.success + bucket.error + bucket.notFound + bucket.invalid;
  if (attempted === 0) return null;
  return Math.round((bucket.success / attempted) * 1000) / 10;
}

export function getStats(daysInput: unknown = 30) {
  const days = clampDays(daysInput);
  const since = periodStartIso(days);
  const rows = getDb()
    .query("SELECT created_at, platform, status, reused FROM conversions WHERE created_at >= ? ORDER BY id ASC")
    .all(since) as Array<{ created_at: string; platform: string; status: string; reused: number }>;

  const totals = emptyBucket();
  const byPlatform = new Map<string, Bucket>();
  const byStatus = new Map<string, number>();
  const byDay = new Map<string, Bucket>();

  for (const row of rows) {
    addRow(totals, row);
    const platformKey = row.platform in PLATFORM_LABELS ? row.platform : "unknown";
    if (!byPlatform.has(platformKey)) byPlatform.set(platformKey, emptyBucket());
    addRow(byPlatform.get(platformKey)!, row);
    byStatus.set(row.status, (byStatus.get(row.status) ?? 0) + 1);
    const dayKey = dayFormatter.format(new Date(row.created_at));
    if (!byDay.has(dayKey)) byDay.set(dayKey, emptyBucket());
    addRow(byDay.get(dayKey)!, row);
  }

  const platforms = [...byPlatform.entries()]
    .map(([id, bucket]) => ({
      id,
      label: PLATFORM_LABELS[id as PlatformId | "unknown"] ?? id,
      ...bucket,
      successRate: rate(bucket),
    }))
    .sort((a, b) => b.requests - a.requests);

  return {
    days,
    since,
    generatedAt: new Date().toISOString(),
    totals: { ...totals, successRate: rate(totals) },
    platforms,
    statuses: [...byStatus.entries()].map(([status, count]) => ({ status, label: STATUS_LABELS[status] ?? status, count })).sort((a, b) => b.count - a.count),
    byDay: [...byDay.entries()]
      .map(([date, bucket]) => ({ date, ...bucket, successRate: rate(bucket) }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    clicksAndSales: {
      available: false,
      note: "Cliques e vendas não são coletados nesta versão. Nenhum relatório de conversões está integrado, então esses números não são exibidos e não devem ser confundidos.",
    },
  };
}

function mapConversion(row: any) {
  return {
    id: Number(row.id),
    createdAt: row.created_at,
    source: row.source,
    telegramUserId: row.telegram_user_id ?? null,
    chatId: row.chat_id ?? null,
    platform: row.platform,
    platformLabel: PLATFORM_LABELS[row.platform as PlatformId | "unknown"] ?? row.platform,
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] ?? row.status,
    errorCode: row.error_code ?? null,
    inputUrl: row.input_url,
    resolvedUrl: row.resolved_url ?? null,
    canonicalKey: row.canonical_key ?? null,
    productId: row.product_id ?? null,
    affiliateUrl: row.affiliate_url ?? null,
    productTitle: row.product_title ?? null,
    price: row.price !== null && row.price !== undefined ? Number(row.price) : null,
    originalPrice: row.original_price !== null && row.original_price !== undefined ? Number(row.original_price) : null,
    discountPercent: row.discount_percent !== null && row.discount_percent !== undefined ? Number(row.discount_percent) : null,
    currency: row.currency ?? null,
    imageUrl: row.image_url ?? null,
    shopName: row.shop_name ?? null,
    reused: Boolean(row.reused),
    dedupedFrom: row.deduped_from !== null && row.deduped_from !== undefined ? Number(row.deduped_from) : null,
    latencyMs: Number(row.latency_ms ?? 0),
    message: row.message ?? "",
  };
}

export type ConversionRecord = ReturnType<typeof mapConversion>;

export function listConversions(options: {
  platform?: string;
  status?: string;
  days?: unknown;
  q?: string;
  limit?: unknown;
  offset?: unknown;
} = {}) {
  const db = getDb();
  const limit = Math.min(Math.max(Number(options.limit) || 25, 1), 100);
  const offset = Math.max(Number(options.offset) || 0, 0);
  const conditions: string[] = [];
  const params: any[] = [];

  if (options.platform && options.platform !== "all") {
    conditions.push("platform = ?");
    params.push(options.platform);
  }
  if (options.status && options.status !== "all") {
    if (options.status === "failed") {
      conditions.push("status IN ('error','not_found','invalid')");
    } else if (options.status === "unavailable") {
      conditions.push("status IN ('unavailable','not_configured','unsupported')");
    } else {
      conditions.push("status = ?");
      params.push(options.status);
    }
  }
  if (options.days !== undefined && options.days !== null && options.days !== "" && Number(options.days) > 0) {
    conditions.push("created_at >= ?");
    params.push(periodStartIso(clampDays(options.days)));
  }
  const q = (options.q ?? "").trim();
  if (q) {
    conditions.push("(product_title LIKE ? OR input_url LIKE ? OR telegram_user_id LIKE ? OR canonical_key LIKE ? OR message LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const total = Number((db.query(`SELECT COUNT(*) AS n FROM conversions ${where}`).get(...params) as { n: number }).n ?? 0);
  const rows = db.query(`SELECT * FROM conversions ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  return { items: rows.map(mapConversion), total, limit, offset };
}

export function getRecentConversions(limit = 8): ConversionRecord[] {
  const rows = getDb().query("SELECT * FROM conversions ORDER BY id DESC LIMIT ?").all(Math.min(Math.max(limit, 1), 50));
  return rows.map(mapConversion);
}

export function getLastConversionForAdmin(): ConversionRecord | null {
  const row = getDb().query("SELECT * FROM conversions ORDER BY id DESC LIMIT 1").get();
  return row ? mapConversion(row) : null;
}

/** Histórico de conversões de um único usuário do Telegram. */
export function listUserConversions(telegramId: string, limit = 10): ConversionRecord[] {
  const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 50);
  const rows = getDb()
    .query("SELECT * FROM conversions WHERE telegram_user_id = ? ORDER BY id DESC LIMIT ?")
    .all(String(telegramId), safeLimit);
  return rows.map(mapConversion);
}

export interface UserStats {
  total: number;
  converted: number;
  success: number;
  alreadyAffiliate: number;
  failed: number;
  reused: number;
  byPlatform: Array<{ id: PlatformId | "unknown"; label: string; count: number }>;
}

/** Resumo pessoal: nunca mistura dados de outros usuários. */
export function getUserStats(telegramId: string): UserStats {
  const rows = getDb()
    .query("SELECT platform, status, reused FROM conversions WHERE telegram_user_id = ?")
    .all(String(telegramId)) as Array<{ platform: string; status: string; reused: number }>;
  const byPlatform = new Map<string, number>();
  let success = 0;
  let alreadyAffiliate = 0;
  let failed = 0;
  let reused = 0;
  for (const row of rows) {
    if (row.reused) reused += 1;
    if (row.status === "success") {
      success += 1;
      const key = row.platform in PLATFORM_LABELS ? row.platform : "unknown";
      byPlatform.set(key, (byPlatform.get(key) ?? 0) + 1);
    } else if (row.status === "already_affiliate") {
      alreadyAffiliate += 1;
      const key = row.platform in PLATFORM_LABELS ? row.platform : "unknown";
      byPlatform.set(key, (byPlatform.get(key) ?? 0) + 1);
    } else if (["error", "not_found", "invalid"].includes(row.status)) {
      failed += 1;
    }
  }
  return {
    total: rows.length,
    converted: success + alreadyAffiliate,
    success,
    alreadyAffiliate,
    failed,
    reused,
    byPlatform: [...byPlatform.entries()]
      .map(([id, count]) => ({
        id: id as PlatformId | "unknown",
        label: PLATFORM_LABELS[id as PlatformId | "unknown"] ?? id,
        count,
      }))
      .sort((a, b) => b.count - a.count),
  };
}

/** Apaga somente o histórico do próprio usuário. Retorna quantos registros foram removidos. */
export function clearUserHistory(telegramId: string): number {
  const id = String(telegramId);
  const result = getDb().query("DELETE FROM conversions WHERE telegram_user_id = ?").run(id);
  getDb().query("UPDATE telegram_users SET conversions = 0 WHERE telegram_id = ?").run(id);
  return Number(result.changes ?? 0);
}

export interface AdminOverview {
  total: number;
  converted: number;
  generated: number;
  alreadyAffiliate: number;
  reused: number;
  failed: number;
  unavailable: number;
  byPlatform: Array<{ id: PlatformId | "unknown"; label: string; total: number; converted: number; failed: number }>;
  recent: ConversionRecord[];
}

/** Visão geral para o painel administrativo. Nunca inclui credenciais nem tokens. */
export function getAdminOverview(): AdminOverview {
  const db = getDb();
  const totals = db
    .query(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success,
         SUM(CASE WHEN status = 'already_affiliate' THEN 1 ELSE 0 END) AS already_affiliate,
         SUM(CASE WHEN reused = 1 THEN 1 ELSE 0 END) AS reused,
         SUM(CASE WHEN status IN ('error','not_found','invalid') THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN status IN ('unavailable','not_configured','unsupported') THEN 1 ELSE 0 END) AS unavailable
       FROM conversions`,
    )
    .get() as Record<string, unknown>;
  const platformRows = db
    .query(
      `SELECT platform,
              COUNT(*) AS total,
              SUM(CASE WHEN status IN ('success','already_affiliate') THEN 1 ELSE 0 END) AS converted,
              SUM(CASE WHEN status IN ('error','not_found','invalid') THEN 1 ELSE 0 END) AS failed
         FROM conversions GROUP BY platform ORDER BY total DESC`,
    )
    .all() as Array<Record<string, unknown>>;
  const num = (value: unknown) => Number(value ?? 0);
  const success = num(totals.success);
  const alreadyAffiliate = num(totals.already_affiliate);
  return {
    total: num(totals.total),
    converted: success + alreadyAffiliate,
    generated: success,
    alreadyAffiliate,
    reused: num(totals.reused),
    failed: num(totals.failed),
    unavailable: num(totals.unavailable),
    byPlatform: platformRows.map((row) => {
      const id = String(row.platform) in PLATFORM_LABELS ? (String(row.platform) as PlatformId | "unknown") : "unknown";
      return {
        id,
        label: PLATFORM_LABELS[id] ?? id,
        total: num(row.total),
        converted: num(row.converted),
        failed: num(row.failed),
      };
    }),
    recent: getRecentConversions(5),
  };
}
