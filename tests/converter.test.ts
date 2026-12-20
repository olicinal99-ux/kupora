import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { closeDb, getDb, initDb } from "../src/db";
import { ensureIntegrationsSeeded, updateIntegration } from "../src/services/integrations";
import { convertLink } from "../src/services/converter";
import { processMessageLinks } from "../src/services/message-flow";
import { buildMessageReply } from "../src/telegram/messages";
import { upsertTelegramUser, getUser } from "../src/services/users";
import { sealJson } from "../src/vault";

process.env.KUPORA_MASTER_KEY = randomBytes(32).toString("base64url");
process.env.KUPORA_QUIET = "1";

function configureShopeeFake(): void {
  updateIntegration("shopee", {
    enabled: true,
    config: { appId: "123456", affiliateId: "123456" },
    secrets: { appSecret: "segredo-de-teste-shopee" },
  });
}

function clearAmazon(): void {
  updateIntegration("amazon", {
    enabled: true,
    config: { clientId: "", partnerTag: "", credentialVersion: "3.1", marketplace: "www.amazon.com.br" },
  });
  getDb()
    .query("UPDATE integrations SET secrets_enc = ? WHERE id = 'amazon'")
    .run(sealJson({ clientSecret: "" }));
}

beforeEach(() => {
  initDb(":memory:");
  ensureIntegrationsSeeded();
});

afterAll(() => {
  closeDb();
});

describe("conversor - caminhos sem chamada externa", () => {
  test("link inválido é registrado como invalid", async () => {
    const outcome = await convertLink("isto não é um link", { source: "telegram", telegramUserId: "100" });
    expect(outcome.ok).toBe(false);
    expect(outcome.status).toBe("invalid");
    expect(outcome.errorCode).toBe("INVALID_URL");
    expect(outcome.affiliateUrl).toBeNull();
    expect(outcome.id).toBeNumber();
  });

  test("loja desconhecida não é convertida", async () => {
    const outcome = await convertLink("https://loja-desconhecida.com.br/produto/1", { source: "painel" });
    expect(outcome.status).toBe("unsupported");
    expect(outcome.errorCode).toBe("UNKNOWN_PLATFORM");
    expect(outcome.platform).toBe("unknown");
    expect(outcome.affiliateUrl).toBeNull();
  });

  test("link curto já afiliado da Shopee é preservado sem chamar a API", async () => {
    const outcome = await convertLink("https://s.shopee.com.br/4VfCuPCdiT", { source: "telegram", telegramUserId: "101" });
    expect(outcome.status).toBe("already_affiliate");
    expect(outcome.ok).toBe(true);
    expect(outcome.affiliateUrl).toBe("https://s.shopee.com.br/4VfCuPCdiT");
    expect(outcome.errorCode).toBe("ALREADY_AFFILIATE");
  });

  test("Mercado Livre retorna indisponível e nunca inventa link", async () => {
    const outcome = await convertLink("https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM", { source: "painel" });
    expect(outcome.status).toBe("unavailable");
    expect(outcome.errorCode).toBe("ML_NO_AFFILIATE_API");
    expect(outcome.affiliateUrl).toBeNull();
    expect(outcome.message).toContain("não oferece API pública de afiliados");
  });

  test("Magalu comum retorna indisponível e nunca inventa link", async () => {
    const outcome = await convertLink("https://www.magazineluiza.com.br/fone/p/12345678/ea/eaau/", { source: "painel" });
    expect(outcome.status).toBe("unavailable");
    expect(outcome.errorCode).toBe("MAGALU_NO_PUBLIC_API");
    expect(outcome.affiliateUrl).toBeNull();
  });

  test("link de vitrine do Magalu é reconhecido como já afiliado", async () => {
    const outcome = await convertLink("https://www.magazinevoce.com.br/minhaloja/fone/p/12345678/", { source: "painel" });
    expect(outcome.status).toBe("already_affiliate");
    expect(outcome.affiliateUrl).toContain("magazinevoce.com.br");
  });

  test("Amazon com tag de associado é reconhecida como já afiliada", async () => {
    const outcome = await convertLink("https://www.amazon.com.br/dp/B09B2SBHQK?tag=outra-tag-20", { source: "painel" });
    expect(outcome.status).toBe("already_affiliate");
    expect(outcome.affiliateUrl).toContain("tag=outra-tag-20");
  });

  test("Amazon sem credenciais retorna not_configured", async () => {
    clearAmazon();
    const outcome = await convertLink("https://www.amazon.com.br/dp/B09B2SBHQK", { source: "painel" });
    expect(outcome.status).toBe("not_configured");
    expect(outcome.errorCode).toBe("INTEGRATION_NOT_CONFIGURED");
    expect(outcome.affiliateUrl).toBeNull();
  });

  test("Amazon sem ASIN retorna invalid", async () => {
    clearAmazon();
    const outcome = await convertLink("https://www.amazon.com.br/avaliacoes/produto", { source: "painel" });
    expect(outcome.status).toBe("invalid");
    expect(outcome.errorCode).toBe("AMAZON_ASIN_MISSING");
  });

  test("Shopee sem AppID retorna not_configured", async () => {
    configureShopeeFake();
    updateIntegration("shopee", { enabled: true, config: { appId: "", affiliateId: "" } });
    const outcome = await convertLink("https://shopee.com.br/product/1/2", { source: "painel" });
    expect(outcome.status).toBe("not_configured");
    expect(outcome.errorCode).toBe("INTEGRATION_NOT_CONFIGURED");
  });

  test("Shopee sem ID de produto retorna invalid", async () => {
    configureShopeeFake();
    const outcome = await convertLink("https://shopee.com.br/loja/oficial", { source: "painel" });
    expect(outcome.status).toBe("invalid");
    expect(outcome.errorCode).toBe("SHOPEE_PRODUCT_ID_MISSING");
  });

  test("integração desativada retorna unavailable", async () => {
    configureShopeeFake();
    updateIntegration("shopee", { enabled: false });
    const outcome = await convertLink("https://shopee.com.br/product/1/2", { source: "painel" });
    expect(outcome.status).toBe("unavailable");
    expect(outcome.errorCode).toBe("INTEGRATION_DISABLED");
  });

  test("produto já convertido recentemente é reaproveitado sem nova chamada", async () => {
    configureShopeeFake();
    const now = new Date().toISOString();
    const inserted = getDb()
      .query(
        `INSERT INTO conversions
          (created_at, source, platform, status, error_code, input_url, canonical_key, product_id, affiliate_url,
           product_title, price, discount_percent, currency, shop_name, reused, latency_ms, message)
         VALUES (?, 'painel', 'shopee', 'success', NULL, ?, ?, ?, ?, ?, ?, ?, 'BRL', ?, 0, 10, ?)`,
      )
      .run(
        now,
        "https://shopee.com.br/product/1396355892/22494456015",
        "shopee:1396355892:22494456015",
        "22494456015",
        "https://s.shopee.com.br/link-cacheado",
        "Fone Teste",
        22.37,
        52,
        "Loja Teste",
        "Link confirmado pela API.",
      );
    const originalId = Number(inserted.lastInsertRowid);

    upsertTelegramUser({ id: 555, first_name: "Teste", username: "teste" });
    const outcome = await convertLink("https://shopee.com.br/product/1396355892/22494456015", {
      source: "telegram",
      telegramUserId: "555",
      chatId: "555",
    });

    expect(outcome.status).toBe("success");
    expect(outcome.reused).toBe(true);
    expect(outcome.dedupedFrom).toBe(originalId);
    expect(outcome.affiliateUrl).toBe("https://s.shopee.com.br/link-cacheado");
    expect(outcome.product?.title).toBe("Fone Teste");
    expect(outcome.product?.price).toBe(22.37);
    expect(outcome.product?.discountPercent).toBe(52);

    const rows = getDb().query("SELECT COUNT(*) AS n FROM conversions").get() as { n: number };
    expect(Number(rows.n)).toBe(2);
    const user = getUser("555");
    expect(user?.requests).toBe(1);
    expect(user?.conversions).toBe(1);
  });

  test("mensagem com texto e dois links converte cada link sem chamada externa", async () => {
    const text =
      "Olha estes achados: https://s.shopee.com.br/4VfCuPCdiT e https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM corre!";
    const results = await processMessageLinks(text, { source: "telegram", telegramUserId: "201", chatId: "201" });
    expect(results).toHaveLength(2);
    expect(results[0].outcome?.status).toBe("already_affiliate");
    expect(results[1].outcome?.status).toBe("unavailable");
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain("Encontrei 2 links na sua mensagem! 💜");
    expect(reply.html).toContain("Prontinho! Converti os links que consegui. 🛍️");
    expect(reply.html).toContain("https://s.shopee.com.br/4VfCuPCdiT");
    expect(reply.html).toContain("https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM");
    expect(reply.html).not.toContain("Olha estes achados:");
    expect(reply.html).not.toContain("corre!");
    expect(reply.buttonUrl).toBeNull();
  });

  test("registro antigo fora da janela de deduplicação não é reaproveitado", async () => {
    configureShopeeFake();
    updateIntegration("shopee", { enabled: false });
    const old = new Date(Date.now() - 48 * 3600_000).toISOString();
    getDb()
      .query(
        `INSERT INTO conversions (created_at, source, platform, status, input_url, canonical_key, product_id, affiliate_url, reused, latency_ms, message)
         VALUES (?, 'painel', 'shopee', 'success', ?, ?, ?, ?, 0, 10, 'ok')`,
      )
      .run(old, "https://shopee.com.br/product/1/2", "shopee:1:2", "2", "https://s.shopee.com.br/antigo");
    const outcome = await convertLink("https://shopee.com.br/product/1/2", { source: "painel" });
    expect(outcome.reused).toBe(false);
    expect(outcome.status).toBe("unavailable");
    expect(outcome.errorCode).toBe("INTEGRATION_DISABLED");
  });
});
