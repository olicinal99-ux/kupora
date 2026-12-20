import { getDb, nowIso } from "../db";
import { getIntegrationDef, INTEGRATION_DEFS, type IntegrationDefinition, type IntegrationId } from "../integrations/catalog";
import { logEvent } from "../logger";
import { openJson, sealJson } from "../vault";

export type IntegrationStatus = "connected" | "limited" | "error" | "not_configured" | "untested" | "disabled";

export interface IntegrationRow {
  id: string;
  enabled: number;
  config_json: string;
  secrets_enc: string;
  status: IntegrationStatus;
  status_message: string | null;
  last_tested_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  updated_at: string;
}

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

function seedValues(id: IntegrationId): { config: Record<string, string>; secrets: Record<string, string> } {
  switch (id) {
    case "mercado_livre":
      return {
        config: {
          apiBase: env("ML_API_BASE") || "https://celx.com.br/api/v1",
          mcpUrl: env("ML_MCP_URL") || "https://celx.com.br/mcp",
          clientId: env("ML_CLIENT_ID"),
          affiliateTag: env("ML_AFFILIATE_TAG") || env("ML_AFFILIATE_ID"),
        },
        secrets: {
          apiToken: env("ML_API_TOKEN"),
          mcpAccessToken: env("ML_MCP_ACCESS_TOKEN"),
          clientSecret: env("ML_CLIENT_SECRET"),
          refreshToken: env("ML_REFRESH_TOKEN"),
          cookiesJson: env("ML_AFFILIATE_COOKIES_JSON"),
        },
      };
    case "shopee":
      return {
        config: { appId: env("SHOPEE_APP_ID"), affiliateId: env("SHOPEE_AFFILIATE_ID") },
        secrets: { appSecret: env("SHOPEE_APP_SECRET") },
      };
    case "amazon":
      return {
        config: {
          clientId: env("AMAZON_CLIENT_ID"),
          partnerTag: env("AMAZON_PARTNER_TAG"),
          credentialVersion: env("AMAZON_CREDENTIAL_VERSION") || "3.1",
          marketplace: env("AMAZON_MARKETPLACE") || "www.amazon.com.br",
        },
        secrets: { clientSecret: env("AMAZON_CLIENT_SECRET") },
      };
    case "magalu":
      return { config: { affiliateId: env("MAGALU_AFFILIATE_ID") }, secrets: {} };
    case "telegram":
      return {
        config: { botUsername: env("TELEGRAM_BOT_USERNAME") || "kupora_bot" },
        secrets: { botToken: env("TELEGRAM_BOT_TOKEN") },
      };
  }
}

export function ensureIntegrationsSeeded(): void {
  const db = getDb();
  for (const def of INTEGRATION_DEFS) {
    const existing = db.query("SELECT id FROM integrations WHERE id = ?").get(def.id) as { id: string } | null;
    if (existing) continue;
    const seed = seedValues(def.id);
    const config: Record<string, string> = {};
    for (const field of def.fields) {
      if (field.type === "secret") continue;
      config[field.key] = seed.config[field.key] ?? "";
    }
    const secrets: Record<string, string> = {};
    for (const field of def.fields) {
      if (field.type !== "secret") continue;
      secrets[field.key] = seed.secrets[field.key] ?? "";
    }
    db.query(
      "INSERT INTO integrations (id, enabled, config_json, secrets_enc, status, updated_at) VALUES (?, 1, ?, ?, 'untested', ?)",
    ).run(def.id, JSON.stringify(config), sealJson(secrets), nowIso());
  }
}

/**
 * Modo somente-bot: variáveis de ambiente têm prioridade sobre valores já salvos.
 * Campos de ambiente vazios preservam o valor existente. Não altera `enabled`.
 */
export function syncIntegrationsFromEnv(): void {
  ensureIntegrationsSeeded();
  const db = getDb();
  for (const def of INTEGRATION_DEFS) {
    const row = getIntegrationRow(def.id);
    if (!row) continue;
    const seed = seedValues(def.id);
    const config = parseConfig(row);
    const secrets = parseSecrets(row);
    let changed = false;
    for (const field of def.fields) {
      if (field.type === "secret") {
        const value = seed.secrets[field.key];
        if (value) {
          secrets[field.key] = value;
          changed = true;
        }
      } else {
        const value = seed.config[field.key];
        if (value) {
          config[field.key] = value;
          changed = true;
        }
      }
    }
    if (changed) {
      db.query("UPDATE integrations SET config_json = ?, secrets_enc = ?, updated_at = ? WHERE id = ?").run(
        JSON.stringify(config),
        sealJson(secrets),
        nowIso(),
        def.id,
      );
    }
  }
}

export function getIntegrationRow(id: string): IntegrationRow | null {
  return getDb().query("SELECT * FROM integrations WHERE id = ?").get(id) as IntegrationRow | null;
}

export function parseConfig(row: IntegrationRow): Record<string, string> {
  try {
    const parsed = JSON.parse(row.config_json || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function parseSecrets(row: IntegrationRow): Record<string, string> {
  try {
    const parsed = openJson<Record<string, string>>(row.secrets_enc);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    logEvent("error", "vault", `Não foi possível abrir os segredos da integração ${row.id}`, {
      error: error instanceof Error ? error.message : String(error),
    });
    return {};
  }
}

export function getValuesFromRow(def: IntegrationDefinition, row: IntegrationRow): Record<string, string> {
  const config = parseConfig(row);
  const secrets = parseSecrets(row);
  const values: Record<string, string> = {};
  for (const field of def.fields) {
    values[field.key] = String((field.type === "secret" ? secrets[field.key] : config[field.key]) ?? "");
  }
  return values;
}

export function getIntegrationValues(id: IntegrationId): Record<string, string> {
  const def = getIntegrationDef(id);
  const row = getIntegrationRow(id);
  if (!def || !row) return {};
  return getValuesFromRow(def, row);
}

export function getIntegrationSecret(id: IntegrationId, fieldKey: string): string {
  const def = getIntegrationDef(id);
  const row = getIntegrationRow(id);
  if (!def || !row) return "";
  const field = def.fields.find((item) => item.key === fieldKey);
  if (!field || field.type !== "secret") return "";
  return parseSecrets(row)[fieldKey] ?? "";
}

export function missingLabels(def: IntegrationDefinition, keys: string[], values: Record<string, string>): string[] {
  return keys
    .filter((key) => !values[key] || !values[key].trim())
    .map((key) => def.fields.find((field) => field.key === key)?.label ?? key);
}

/** Usado pelo conversor: verifica se a integração está ativa e com os campos obrigatórios preenchidos. */
export function isIntegrationReadyForConversion(id: IntegrationId): boolean {
  const def = getIntegrationDef(id);
  const row = getIntegrationRow(id);
  if (!def || !row || !row.enabled) return false;
  const values = getValuesFromRow(def, row);
  return missingLabels(def, def.requiredForConversion, values).length === 0;
}

export function isIntegrationEnabled(id: IntegrationId): boolean {
  return Boolean(getIntegrationRow(id)?.enabled);
}
