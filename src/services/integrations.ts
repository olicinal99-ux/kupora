import { getDb, nowIso } from "../db";
import { getIntegrationDef, INTEGRATION_DEFS, type IntegrationDefinition, type IntegrationField, type IntegrationId } from "../integrations/catalog";
import { IntegrationError } from "../http";
import { logEvent, redact } from "../logger";
import { sealJson } from "../vault";
import { testShopee } from "../marketplaces/shopee";
import { testAmazon } from "../marketplaces/amazon";
import { testMercadoLivreAffiliateConfig } from "../marketplaces/mercado-livre-affiliate";
import { testMagalu } from "../marketplaces/magalu";
import { testTelegram } from "../telegram/api";
import {
  getIntegrationRow,
  getValuesFromRow,
  missingLabels,
  parseConfig,
  parseSecrets,
  type IntegrationRow,
  type IntegrationStatus,
} from "./integration-store";

export {
  ensureIntegrationsSeeded,
  syncIntegrationsFromEnv,
  getIntegrationValues,
  getIntegrationSecret,
  isIntegrationEnabled,
  isIntegrationReadyForConversion,
} from "./integration-store";
export type { IntegrationStatus } from "./integration-store";

export interface PublicIntegrationField extends IntegrationField {
  value?: string;
  secretSet?: boolean;
  secretMasked?: string;
}

export interface PublicIntegration {
  id: IntegrationId;
  name: string;
  kind: "marketplace" | "telegram";
  description: string;
  limitation: string | null;
  enabled: boolean;
  status: IntegrationStatus;
  statusLabel: string;
  statusMessage: string | null;
  lastTestedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  missingForTest: string[];
  missingForConversion: string[];
  readyForConversion: boolean;
  fields: PublicIntegrationField[];
  docs: { label: string; url: string } | null;
}

const STATUS_LABELS: Record<IntegrationStatus, string> = {
  connected: "Conectado",
  limited: "Limitado",
  error: "Erro",
  not_configured: "Não configurado",
  untested: "Não testado",
  disabled: "Desativada",
};

function maskSecret(value: string): string {
  if (!value) return "";
  if (value.length <= 6) return "••••••";
  // Valores longos (ex.: JSON de cookies) nunca mostram nem o final.
  if (value.length > 64) return "••••••";
  return `••••••••${value.slice(-4)}`;
}

function decorate(def: IntegrationDefinition, row: IntegrationRow): PublicIntegration {
  const values = getValuesFromRow(def, row);
  const missingTest = missingLabels(def, def.requiredForTest, values);
  const missingConversion = missingLabels(def, def.requiredForConversion, values);
  let status: IntegrationStatus = row.status;
  let statusMessage = row.status_message;
  if (!row.enabled) {
    status = "disabled";
    statusMessage = "Integração desativada.";
  } else if (missingTest.length > 0 && (row.status === "untested" || row.status === "not_configured")) {
    status = "not_configured";
    statusMessage = `Faltam campos obrigatórios: ${missingTest.join(", ")}.`;
  }

  const fields: PublicIntegrationField[] = def.fields.map((field) => {
    if (field.type === "secret") {
      const secret = values[field.key] ?? "";
      return { ...field, secretSet: Boolean(secret), secretMasked: maskSecret(secret) };
    }
    return { ...field, value: values[field.key] ?? "" };
  });

  return {
    id: def.id,
    name: def.name,
    kind: def.kind,
    description: def.description,
    limitation: def.limitation ?? null,
    enabled: Boolean(row.enabled),
    status,
    statusLabel: STATUS_LABELS[status],
    statusMessage,
    lastTestedAt: row.last_tested_at,
    lastSuccessAt: row.last_success_at,
    lastError: row.last_error,
    missingForTest: missingTest,
    missingForConversion: missingConversion,
    readyForConversion: Boolean(row.enabled) && missingConversion.length === 0,
    fields,
    docs: def.docs ?? null,
  };
}

export function listPublicIntegrations(): PublicIntegration[] {
  return INTEGRATION_DEFS.map((def) => {
    const row = getIntegrationRow(def.id);
    if (!row) throw new Error(`Integração ${def.id} não inicializada`);
    return decorate(def, row);
  });
}

export function getPublicIntegration(id: string): PublicIntegration | null {
  const def = getIntegrationDef(id);
  if (!def) return null;
  const row = getIntegrationRow(id);
  return row ? decorate(def, row) : null;
}

export function updateIntegration(
  id: string,
  payload: { enabled?: unknown; config?: Record<string, unknown>; secrets?: Record<string, unknown> },
): PublicIntegration {
  const def = getIntegrationDef(id);
  const row = getIntegrationRow(id);
  if (!def || !row) throw new Error("Integração não encontrada");

  const config = parseConfig(row);
  const secrets = parseSecrets(row);
  const incomingConfig = payload.config && typeof payload.config === "object" ? payload.config : {};
  const incomingSecrets = payload.secrets && typeof payload.secrets === "object" ? payload.secrets : {};

  for (const field of def.fields) {
    if (field.type === "secret") {
      const raw = incomingSecrets[field.key];
      if (typeof raw === "string" && raw.trim() !== "") {
        secrets[field.key] = raw.trim().slice(0, 2000);
      }
    } else {
      if (!(field.key in incomingConfig)) continue;
      const value = String(incomingConfig[field.key] ?? "").trim().slice(0, 500);
      if (field.type === "select" && field.options && !field.options.includes(value)) {
        throw new Error(`Valor inválido para ${field.label}`);
      }
      config[field.key] = value;
    }
  }

  const enabled = typeof payload.enabled === "boolean" ? payload.enabled : Boolean(row.enabled);
  getDb()
    .query(
      `UPDATE integrations
         SET enabled = ?, config_json = ?, secrets_enc = ?, status = 'untested', status_message = NULL,
             last_error = NULL, updated_at = ?
       WHERE id = ?`,
    )
    .run(enabled ? 1 : 0, JSON.stringify(config), sealJson(secrets), nowIso(), id);

  logEvent("info", "integrations", `Configuração salva: ${def.name}`, { integration: id, enabled });
  return getPublicIntegration(id)!;
}

export function revealIntegrationSecret(id: string, fieldKey: string): string {
  const def = getIntegrationDef(id);
  const row = getIntegrationRow(id);
  if (!def || !row) throw new Error("Integração não encontrada");
  const field = def.fields.find((item) => item.key === fieldKey);
  if (!field || field.type !== "secret") throw new Error("Campo secreto inválido");
  return parseSecrets(row)[fieldKey] ?? "";
}

function setTestResult(id: string, status: IntegrationStatus, message: string, technicalError?: string): void {
  const now = nowIso();
  const success = status === "connected" || status === "limited";
  getDb()
    .query(
      `UPDATE integrations
         SET status = ?, status_message = ?, last_tested_at = ?, last_error = ?,
             last_success_at = CASE WHEN ? = 1 THEN ? ELSE last_success_at END,
             updated_at = ?
       WHERE id = ?`,
    )
    .run(status, message, now, technicalError ? redact(technicalError).slice(0, 1000) : null, success ? 1 : 0, now, now, id);
}

/** Testa a integração de forma real, sem simular resultados. */
export async function testIntegration(id: string): Promise<PublicIntegration> {
  const def = getIntegrationDef(id);
  const row = getIntegrationRow(id);
  if (!def || !row) throw new Error("Integração não encontrada");
  const values = getValuesFromRow(def, row);
  const missing = missingLabels(def, def.requiredForTest, values);
  if (missing.length > 0) {
    const message = `Faltam campos obrigatórios: ${missing.join(", ")}.`;
    setTestResult(id, "not_configured", message);
    return getPublicIntegration(id)!;
  }

  try {
    let result: { status: "connected" | "limited"; message: string };
    switch (id) {
      case "shopee":
        result = await testShopee({ appId: values.appId, appSecret: values.appSecret });
        break;
      case "amazon":
        result = await testAmazon({
          clientId: values.clientId,
          clientSecret: values.clientSecret,
          partnerTag: values.partnerTag,
          credentialVersion: values.credentialVersion,
          marketplace: values.marketplace,
        });
        break;
      case "mercado_livre":
        result = testMercadoLivreAffiliateConfig({
          tag: values.affiliateTag,
          cookiesJson: values.cookiesJson,
        });
        break;
      case "magalu":
        result = await testMagalu();
        break;
      case "telegram":
        result = await testTelegram({ botToken: values.botToken, botUsername: values.botUsername });
        break;
    }
    setTestResult(id, result.status, result.message);
    logEvent("info", "integrations", `Teste concluído: ${def.name} (${result.status})`, { integration: id });
  } catch (error) {
    const code = error instanceof IntegrationError ? error.code : "TEST_ERROR";
    const userMessage = error instanceof IntegrationError ? error.userMessage : "Falha inesperada ao testar a integração.";
    const technical = error instanceof Error ? error.message : String(error);
    const detail = redact(technical && technical !== userMessage ? `${userMessage} Detalhe: ${technical}` : userMessage).slice(0, 1000);
    setTestResult(id, "error", userMessage, detail);
    logEvent("warn", "integrations", `Teste falhou: ${def.name} [${code}]`, { integration: id, error: detail });
  }
  return getPublicIntegration(id)!;
}
