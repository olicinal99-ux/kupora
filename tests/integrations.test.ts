import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { closeDb, getDb, initDb } from "../src/db";
import {
  ensureIntegrationsSeeded,
  getPublicIntegration,
  listPublicIntegrations,
  revealIntegrationSecret,
  testIntegration,
  updateIntegration,
} from "../src/services/integrations";

process.env.KUPORA_MASTER_KEY = randomBytes(32).toString("base64url");
process.env.KUPORA_QUIET = "1";
delete process.env.AMAZON_CLIENT_ID;
delete process.env.AMAZON_CLIENT_SECRET;
delete process.env.AMAZON_PARTNER_TAG;

beforeEach(() => {
  initDb(":memory:");
  ensureIntegrationsSeeded();
});

afterAll(() => {
  closeDb();
});

describe("integrações e cofre", () => {
  test("seed cria as cinco integrações e é idempotente", () => {
    ensureIntegrationsSeeded();
    const rows = getDb().query("SELECT COUNT(*) AS n FROM integrations").get() as { n: number };
    expect(Number(rows.n)).toBe(5);
    expect(listPublicIntegrations().map((item) => item.id)).toEqual(["mercado_livre", "shopee", "amazon", "magalu", "telegram"]);
  });

  test("segredo salvo não aparece na listagem pública e pode ser revelado", () => {
    const secretValue = "segredo-super-secreto-1234";
    updateIntegration("shopee", {
      enabled: true,
      config: { appId: "123", affiliateId: "123" },
      secrets: { appSecret: secretValue },
    });
    const integration = getPublicIntegration("shopee")!;
    expect(JSON.stringify(integration)).not.toContain(secretValue);
    const field = integration.fields.find((item) => item.key === "appSecret")!;
    expect(field.value).toBeUndefined();
    expect(field.secretSet).toBe(true);
    expect(field.secretMasked).toBe("••••••••1234");
    expect(revealIntegrationSecret("shopee", "appSecret")).toBe(secretValue);
  });

  test("salvar sem preencher segredo mantém o valor existente", () => {
    updateIntegration("shopee", { configured: true, config: { appId: "123" }, secrets: { appSecret: "primeiro-segredo" } } as any);
    updateIntegration("shopee", { config: { appId: "456", affiliateId: "456" }, secrets: {} });
    expect(revealIntegrationSecret("shopee", "appSecret")).toBe("primeiro-segredo");
    expect(getPublicIntegration("shopee")!.fields.find((item) => item.key === "appId")!.value).toBe("456");
  });

  test("valor inválido em select é rejeitado", () => {
    expect(() => updateIntegration("amazon", { config: { credentialVersion: "9.9" } })).toThrow("Valor inválido");
  });

  test("Magalu retorna limitado com limitação explícita, sem simular conexão", async () => {
    const result = await testIntegration("magalu");
    expect(result.status).toBe("limited");
    expect(result.statusMessage).toContain("sem API pública de afiliados");
    expect(result.lastTestedAt).toBeString();
  });

  test("Amazon sem credenciais fica not_configured e lista os campos faltantes", async () => {
    const result = await testIntegration("amazon");
    expect(result.status).toBe("not_configured");
    expect(result.missingForTest.length).toBeGreaterThan(0);
    expect(result.statusMessage).toContain("Faltam campos obrigatórios");
  });
});
