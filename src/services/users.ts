import { getDb, nowIso } from "../db";

export interface TelegramUser {
  telegramId: string;
  username: string | null;
  firstName: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  blocked: boolean;
  blockedAt: string | null;
  requests: number;
  conversions: number;
}

function mapRow(row: any): TelegramUser {
  return {
    telegramId: String(row.telegram_id),
    username: row.username ?? null,
    firstName: row.first_name ?? null,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    blocked: Boolean(row.blocked),
    blockedAt: row.blocked_at ?? null,
    requests: Number(row.requests ?? 0),
    conversions: Number(row.conversions ?? 0),
  };
}

export function upsertTelegramUser(from: { id: number | string; username?: string; first_name?: string }): TelegramUser {
  const id = String(from.id);
  const now = nowIso();
  getDb()
    .query(
      `INSERT INTO telegram_users (telegram_id, username, first_name, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(telegram_id) DO UPDATE SET
         username = excluded.username,
         first_name = excluded.first_name,
         last_seen_at = excluded.last_seen_at`,
    )
    .run(id, from.username ?? null, from.first_name ?? null, now, now);
  return getUser(id)!;
}

export function getUser(telegramId: string): TelegramUser | null {
  const row = getDb().query("SELECT * FROM telegram_users WHERE telegram_id = ?").get(String(telegramId));
  return row ? mapRow(row) : null;
}

export function isUserBlocked(telegramId: string): boolean {
  return Boolean(getUser(telegramId)?.blocked);
}

export function setUserBlocked(telegramId: string, blocked: boolean): TelegramUser {
  const id = String(telegramId);
  const now = nowIso();
  const existing = getUser(id);
  if (!existing) {
    getDb()
      .query(
        `INSERT INTO telegram_users (telegram_id, first_seen_at, last_seen_at, blocked, blocked_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, now, now, blocked ? 1 : 0, blocked ? now : null);
  } else {
    getDb()
      .query("UPDATE telegram_users SET blocked = ?, blocked_at = ? WHERE telegram_id = ?")
      .run(blocked ? 1 : 0, blocked ? now : null, id);
  }
  return getUser(id)!;
}

export function listBroadcastRecipients(): string[] {
  const rows = getDb()
    .query("SELECT telegram_id FROM telegram_users WHERE blocked = 0 ORDER BY last_seen_at DESC")
    .all() as Array<{ telegram_id: string }>;
  return rows.map((row) => String(row.telegram_id));
}

export function countUsers(): { total: number; blocked: number } {
  const row = getDb().query("SELECT COUNT(*) AS total, COALESCE(SUM(blocked), 0) AS blocked FROM telegram_users").get() as {
    total: number;
    blocked: number;
  };
  return { total: Number(row.total ?? 0), blocked: Number(row.blocked ?? 0) };
}

export function listUsers(options: { q?: string; limit?: number; offset?: number } = {}): { items: TelegramUser[]; total: number; limit: number; offset: number } {
  const db = getDb();
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 200);
  const offset = Math.max(Number(options.offset) || 0, 0);
  const q = (options.q ?? "").trim();
  let where = "";
  const params: any[] = [];
  if (q) {
    where = "WHERE telegram_id LIKE ? OR username LIKE ? OR first_name LIKE ?";
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  const total = Number((db.query(`SELECT COUNT(*) AS n FROM telegram_users ${where}`).get(...params) as { n: number }).n ?? 0);
  const rows = db.query(`SELECT * FROM telegram_users ${where} ORDER BY last_seen_at DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  return { items: rows.map(mapRow), total, limit, offset };
}

export function countActiveUsers(sinceIso: string): number {
  const row = getDb()
    .query("SELECT COUNT(*) AS n FROM telegram_users WHERE last_seen_at >= ?")
    .get(sinceIso) as { n: number };
  return Number(row.n ?? 0);
}

export function countRecentRequests(telegramId: string, sinceIso: string): number {
  const row = getDb()
    .query("SELECT COUNT(*) AS n FROM conversions WHERE telegram_user_id = ? AND created_at >= ?")
    .get(String(telegramId), sinceIso) as { n: number };
  return Number(row.n ?? 0);
}
