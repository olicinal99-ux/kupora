import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { closeDb, getDb, initDb } from "../src/db";
import { ensureIntegrationsSeeded, updateIntegration } from "../src/services/integrations";
import { buildMessageText } from "../src/telegram/message-content";
import { clearUserHistory, getAdminOverview, getUserStats, listUserConversions } from "../src/services/stats";
import { findCachedSuccess } from "../src/services/conversion-store";
import { getAutoDeleteMinutes, setAutoDeleteMinutes } from "../src/settings";
import { countActiveUsers, upsertTelegramUser } from "../src/services/users";
import { processMessageLinks } from "../src/services/message-flow";
import {
  UNSUPPORTED_STORE_MESSAGE,
  adminHealthText,
  adminMarketplaceStatusText,
  adminMenuText,
  adminStatsText,
  adminUsersText,
  buildMessageReply,
  publicMarketplacesText,
  userHistoryText,
  userStatsText,
} from "../src/telegram/messages";
import type { BotStatus } from "../src/telegram/types";
import type { ConversionOutcome } from "../src/types";

process.env.KUPORA_MASTER_KEY = randomBytes(32).toString("base64url");
process.env.KUPORA_QUIET = "1";

const BOT_STATUS: BotStatus = {
  state: "running",
  username: "kupora_bot",
  lastPollAt: null,
  lastError: null,
  startedAt: null,
  mcpVerified: true,
};

function insertConversion(input: {
  userId?: string | null;
  platform?: string;
  status?: string;
  inputUrl?: string;
  affiliateUrl?: string | null;
  reused?: number;
  accountKey?: string | null;
  createdAt?: string;
}): number {
  const result = getDb()
    .query(
      `INSERT INTO conversions
        (created_at, source, telegram_user_id, platform, status, input_url, canonical_key, affiliate_url,
         reused, latency_ms, message, account_key)
       VALUES (?, 'telegram', ?, ?, ?, ?, ?, ?, ?, 5, 'ok', ?)`,
    )
    .run(
      input.createdAt ?? new Date().toISOString(),
      input.userId ?? null,
      input.platform ?? "shopee",
      input.status ?? "success",
      input.inputUrl ?? "https://shopee.com.br/product/1/2",
      input.platform === "shopee" ? "shopee:1:2" : null,
      input.affiliateUrl ?? "https://s.shopee.com.br/novo",
      input.reused ?? 0,
      input.accountKey ?? null,
    );
  return Number(result.lastInsertRowid);
}

function makeOutcome(overrides: Partial<ConversionOutcome> = {}): ConversionOutcome {
  return {
    id: 1,
    ok: true,
    status: "success",
    platform: "shopee",
    message: "Link gerado.",
    errorCode: null,
    inputUrl: "https://shopee.com.br/product/1/2",
    resolvedUrl: null,
    affiliateUrl: "https://s.shopee.com.br/novo",
    product: null,
    productId: "2",
    canonicalKey: "shopee:1:2",
    reused: false,
    dedupedFrom: null,
    latencyMs: 5,
    ...overrides,
  };
}

beforeEach(() => {
  initDb(":memory:");
  ensureIntegrationsSeeded();
});

afterAll(() => {
  closeDb();
});

describe("legendas de mídia e entidades", () => {
  test("foto com legenda contendo link é lida sem baixar a imagem", () => {
    const content = buildMessageText({
      photo: [{ file_id: "abc", width: 100, height: 100 }],
      caption: "Confira Mangá Artesanal Boruto por R$60,00. Encontre na Shopee agora!\nhttps://br.shp.ee/YXoE3Pto",
    });
    expect(content.hasMedia).toBe(true);
    expect(content.mediaType).toBe("photo");
    expect(content.text).toContain("Mangá Artesanal Boruto");
    expect(content.text).toContain("https://br.shp.ee/YXoE3Pto");
  });

  test("vídeo com legenda é lido", () => {
    const content = buildMessageText({
      video: { file_id: "v1" },
      caption: "Olha esse vídeo https://shopee.com.br/product/1/2",
    });
    expect(content.mediaType).toBe("video");
    expect(content.text).toContain("https://shopee.com.br/product/1/2");
  });

  test("documento com legenda é lido", () => {
    const content = buildMessageText({
      document: { file_id: "d1" },
      caption: "Produto no Mercado Livre: https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM",
    });
    expect(content.mediaType).toBe("document");
    expect(content.text).toContain("MLB-1234567890");
  });

  test("item de álbum de fotos com legenda é lido", () => {
    const content = buildMessageText({
      media_group_id: "album-1",
      photo: [{ file_id: "p1" }],
      caption: "Achado: https://shopee.com.br/product/1/2",
    });
    expect(content.mediaType).toBe("photo");
    expect(content.text).toContain("https://shopee.com.br/product/1/2");
  });

  test("legenda sem link não gera link", () => {
    const content = buildMessageText({ photo: [{ file_id: "p1" }], caption: "Só a foto do produto, sem link" });
    expect(content.text).toBe("Só a foto do produto, sem link");
    expect(content.text).not.toContain("http");
  });

  test("entidade text_link adiciona URL escondida no texto", () => {
    const content = buildMessageText({
      text: "Olha este produto",
      entities: [{ type: "text_link", offset: 0, length: 5, url: "https://shopee.com.br/product/1/2" }],
    });
    expect(content.text).toContain("Olha este produto");
    expect(content.text).toContain("https://shopee.com.br/product/1/2");
  });

  test("mensagem sem texto nem legenda retorna vazio", () => {
    const content = buildMessageText({ photo: [{ file_id: "p1" }] });
    expect(content.text).toBe("");
    expect(content.hasMedia).toBe(true);
  });
});

describe("histórico e estatísticas por usuário", () => {
  test("cada usuário vê apenas o próprio histórico", () => {
    insertConversion({ userId: "111", platform: "shopee", status: "success" });
    insertConversion({ userId: "111", platform: "mercado_livre", status: "unavailable", affiliateUrl: null });
    insertConversion({ userId: "222", platform: "shopee", status: "success", inputUrl: "https://shopee.com.br/product/3/4" });

    const mine = listUserConversions("111", 10);
    expect(mine).toHaveLength(2);
    expect(mine.every((item) => item.telegramUserId === "111")).toBe(true);
    expect(listUserConversions("222", 10)).toHaveLength(1);
    expect(listUserConversions("333", 10)).toHaveLength(0);
  });

  test("estatísticas pessoais contam convertidos, falhas e marketplaces", () => {
    insertConversion({ userId: "111", platform: "shopee", status: "success" });
    insertConversion({ userId: "111", platform: "shopee", status: "already_affiliate" });
    insertConversion({ userId: "111", platform: "amazon", status: "error", affiliateUrl: null });
    insertConversion({ userId: "222", platform: "shopee", status: "success" });

    const stats = getUserStats("111");
    expect(stats.total).toBe(3);
    expect(stats.converted).toBe(2);
    expect(stats.alreadyAffiliate).toBe(1);
    expect(stats.failed).toBe(1);
    expect(stats.byPlatform.find((item) => item.id === "shopee")?.count).toBe(2);
    expect(userStatsText(stats)).toContain("Links convertidos: <b>2</b>");
    expect(userStatsText(stats)).toContain("Shopee");
  });

  test("limpar histórico apaga só os dados do próprio usuário", () => {
    insertConversion({ userId: "111" });
    insertConversion({ userId: "111" });
    insertConversion({ userId: "222" });
    const removed = clearUserHistory("111");
    expect(removed).toBe(2);
    expect(listUserConversions("111", 10)).toHaveLength(0);
    expect(listUserConversions("222", 10)).toHaveLength(1);
  });

  test("histórico vazio tem mensagem amigável", () => {
    expect(userHistoryText([])).toContain("ainda não tem conversões");
  });

  test("tempo de limpeza automática é salvo por usuário", () => {
    expect(getAutoDeleteMinutes("111")).toBeNull();
    setAutoDeleteMinutes("111", 5);
    expect(getAutoDeleteMinutes("111")).toBe(5);
    expect(getAutoDeleteMinutes("222")).toBeNull();
    setAutoDeleteMinutes("111", 0);
    expect(getAutoDeleteMinutes("111")).toBeNull();
  });

  test("usuários ativos são contados pela última atividade", () => {
    upsertTelegramUser({ id: 111, first_name: "Ativo" });
    upsertTelegramUser({ id: 222, first_name: "Antigo" });
    const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
    getDb().query("UPDATE telegram_users SET last_seen_at = ? WHERE telegram_id = '222'").run(old);
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    expect(countActiveUsers(since)).toBe(1);
  });
});

describe("cache isolado por conta", () => {
  test("link de outra conta não é reaproveitado", () => {
    insertConversion({ platform: "shopee", status: "success", accountKey: "shopee:conta-antiga" });
    const now = Date.now();
    expect(findCachedSuccess("shopee", "shopee:1:2", now, "shopee:conta-nova")).toBeNull();
    expect(findCachedSuccess("shopee", "shopee:1:2", now, "shopee:conta-antiga")).not.toBeNull();
  });

  test("registro antigo sem conta salva continua aceito", () => {
    insertConversion({ platform: "shopee", status: "success", accountKey: null });
    expect(findCachedSuccess("shopee", "shopee:1:2", Date.now(), "shopee:conta-nova")).not.toBeNull();
  });
});

describe("painel administrativo", () => {
  test("visão geral soma conversões, sucesso, falhas e marketplaces", () => {
    insertConversion({ userId: "111", platform: "shopee", status: "success" });
    insertConversion({ userId: "111", platform: "shopee", status: "already_affiliate" });
    insertConversion({ userId: "222", platform: "mercado_livre", status: "unavailable", affiliateUrl: null });
    insertConversion({ userId: "222", platform: "amazon", status: "error", affiliateUrl: null });

    const overview = getAdminOverview();
    expect(overview.total).toBe(4);
    expect(overview.converted).toBe(2);
    expect(overview.failed).toBe(1);
    expect(overview.unavailable).toBe(1);
    expect(overview.byPlatform.length).toBe(3);
    expect(overview.recent.length).toBeGreaterThan(0);

    const statsText = adminStatsText(overview);
    expect(statsText).toContain("Total de conversões: <b>4</b>");
    expect(statsText).toContain("Shopee");
    expect(statsText).toContain("Últimas atividades");
  });

  test("menu, usuários e marketplaces não expõem segredos", () => {
    const secret = "segredo-super-secreto-xyz";
    updateIntegration("shopee", {
      enabled: true,
      config: { appId: "123456", affiliateId: "123456" },
      secrets: { appSecret: secret },
    });
    upsertTelegramUser({ id: 111, first_name: "Teste" });
    const overview = getAdminOverview();
    const menu = adminMenuText(BOT_STATUS, overview, { total: 1, blocked: 0, active7d: 1 });
    const health = adminHealthText(BOT_STATUS);
    const marketplaces = adminMarketplaceStatusText();
    const publicList = publicMarketplacesText();
    const users = adminUsersText({ total: 1, blocked: 0, active7d: 1 });
    for (const text of [menu, health, marketplaces, publicList, users]) {
      expect(text).not.toContain(secret);
    }
    expect(menu).toContain("Painel administrativo");
    expect(health).toContain("Shopee");
    expect(publicList).toContain("Shopee");
    expect(publicList).toContain("Mercado Livre");
  });
});

describe("respostas com vários links", () => {
  test("avisa quantos links foram encontrados", async () => {
    const text = "https://shopee.com.br/product/1/2 https://shopee.com.br/product/3/4";
    const results = await processMessageLinks(text, { source: "telegram" }, async () => makeOutcome());
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain("Encontrei 2 links na sua mensagem! 💜");
  });

  test("marketplace não suportado usa mensagem amigável", () => {
    expect(UNSUPPORTED_STORE_MESSAGE).toBe("Esse marketplace ainda não está disponível no Kupora.");
  });
});
