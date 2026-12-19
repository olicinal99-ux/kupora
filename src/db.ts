import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

let db: Database | null = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS integrations (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',
  secrets_enc TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'untested',
  status_message TEXT,
  last_tested_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS telegram_users (
  telegram_id TEXT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0,
  blocked_at TEXT,
  requests INTEGER NOT NULL DEFAULT 0,
  conversions INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS conversions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  source TEXT NOT NULL,
  telegram_user_id TEXT,
  chat_id TEXT,
  platform TEXT NOT NULL,
  status TEXT NOT NULL,
  error_code TEXT,
  input_url TEXT NOT NULL,
  resolved_url TEXT,
  canonical_key TEXT,
  product_id TEXT,
  affiliate_url TEXT,
  product_title TEXT,
  price REAL,
  original_price REAL,
  discount_percent INTEGER,
  currency TEXT,
  image_url TEXT,
  shop_name TEXT,
  reused INTEGER NOT NULL DEFAULT 0,
  deduped_from INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  account_key TEXT
);

CREATE INDEX IF NOT EXISTS idx_conversions_created ON conversions(created_at);
CREATE INDEX IF NOT EXISTS idx_conversions_dedupe ON conversions(platform, canonical_key, status, created_at);
CREATE INDEX IF NOT EXISTS idx_conversions_user ON conversions(telegram_user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_conversions_platform ON conversions(platform, created_at);
CREATE INDEX IF NOT EXISTS idx_conversions_cache_account ON conversions(platform, canonical_key, account_key, status, created_at);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  level TEXT NOT NULL,
  scope TEXT NOT NULL,
  message TEXT NOT NULL,
  meta_json TEXT
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  provider TEXT PRIMARY KEY,
  access_token_enc TEXT NOT NULL DEFAULT '',
  refresh_token_enc TEXT NOT NULL DEFAULT '',
  expires_at TEXT,
  connected_at TEXT,
  updated_at TEXT NOT NULL,
  account_id TEXT,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`;

export function initDb(path: string): Database {
  if (db) {
    try {
      db.close();
    } catch {
      // ignora
    }
  }
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  migrateDb(db);
  return db;
}

function migrateDb(database: Database): void {
  try {
    const columns = database.query("PRAGMA table_info(conversions)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "account_key")) {
      database.exec("ALTER TABLE conversions ADD COLUMN account_key TEXT");
    }
  } catch {
    // Migração é best-effort; o schema base continua válido.
  }
}

export function getDb(): Database {
  if (!db) throw new Error("Banco de dados não inicializado");
  return db;
}

export function closeDb(): void {
  if (!db) return;
  try {
    db.close();
  } catch {
    // ignora
  }
  db = null;
}

export function nowIso(): string {
  return new Date().toISOString();
}
