import { describe, expect, test } from "bun:test";
import { analyzeUrl, extractUrls, parseHttpUrl } from "../src/urls";
import { groupMessageLinks, processMessageLinks } from "../src/services/message-flow";
import {
  GENERIC_FAILURE_MESSAGE,
  NO_LINK_MESSAGE,
  UNSUPPORTED_STORE_MESSAGE,
  buildMessageReply,
  reactionEmojiForResults,
} from "../src/telegram/messages";
import type { ConversionOutcome } from "../src/types";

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
    product: {
      title: "Produto Teste",
      price: 59.9,
      originalPrice: null,
      discountPercent: null,
      currency: "BRL",
      imageUrl: null,
      shopName: "Loja Teste",
    },
    productId: "2",
    canonicalKey: "shopee:1:2",
    reused: false,
    dedupedFrom: null,
    latencyMs: 10,
    ...overrides,
  };
}

describe("interpretação de mensagens", () => {
  test("1. mensagem contendo somente um link", async () => {
    const text = "https://shopee.com.br/product/1/2";
    const results = await processMessageLinks(text, { source: "telegram" }, async () => makeOutcome());
    const reply = buildMessageReply(text, results);
    expect(results).toHaveLength(1);
    expect(reply.html).toContain("Prontinho! Seu link já está convertido. 🛍️");
    expect(reply.html).toContain("Produto Teste");
    expect(reply.html).toContain("https://s.shopee.com.br/novo");
    expect(reply.buttonUrl).toBe("https://s.shopee.com.br/novo");
  });

  test("2. mensagem contendo texto antes do link não copia o texto original", async () => {
    const text = "Olha esse produto: https://shopee.com.br/product/1/2";
    const results = await processMessageLinks(text, { source: "telegram" }, async () => makeOutcome());
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain("Prontinho! Seu link já está convertido. 🛍️");
    expect(reply.html).toContain("Produto Teste");
    expect(reply.html).toContain("https://s.shopee.com.br/novo");
    expect(reply.html).not.toContain("https://shopee.com.br/product/1/2");
    expect(reply.html).not.toContain("Olha esse produto:");
  });

  test("3. mensagem contendo texto depois do link usa o bloco do produto", async () => {
    const text = "https://shopee.com.br/product/1/2 corre que acaba";
    const results = await processMessageLinks(text, { source: "telegram" }, async () => makeOutcome());
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain("Produto Teste");
    expect(reply.html).toContain("https://s.shopee.com.br/novo");
    expect(reply.html).not.toContain("corre que acaba");
  });

  test("4. mensagem com texto antes e depois do link não repete o texto", async () => {
    const text = "Corre! https://shopee.com.br/product/1/2 olha isso";
    const results = await processMessageLinks(text, { source: "telegram" }, async () => makeOutcome());
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain("Produto Teste");
    expect(reply.html).toContain("https://s.shopee.com.br/novo");
    expect(reply.html).not.toContain("https://shopee.com.br/product/1/2");
    expect(reply.html).not.toContain("Corre!");
    expect(reply.html).not.toContain("olha isso");
  });

  test("5. legenda com preço, emojis e descrição responde com os dados da loja", async () => {
    const text =
      "Confira Mangá Artesanal Boruto Two Blue Vortex em Português por R$60,00 - R$70,00. Encontre na Shopee agora! https://br.shp.ee/YXoE3Pto";
    const results = await processMessageLinks(text, { source: "telegram" }, async () =>
      makeOutcome({
        product: {
          title: "Mangá Artesanal Boruto Two Blue Vortex",
          price: 60,
          originalPrice: 70,
          discountPercent: null,
          currency: "BRL",
          imageUrl: null,
          shopName: "Loja Teste",
        },
      }),
    );
    const reply = buildMessageReply(text, results);
    expect(results).toHaveLength(1);
    expect(results[0].link.originalUrl).toBe("https://br.shp.ee/YXoE3Pto");
    expect(reply.html).toContain("📦 <b>Mangá Artesanal Boruto Two Blue Vortex</b>");
    expect(reply.html).toContain("💰");
    expect(reply.html).toContain("Loja Teste • Shopee");
    expect(reply.html).toContain("https://s.shopee.com.br/novo");
    expect(reply.html).not.toContain("br.shp.ee");
    expect(reply.html).not.toContain("Encontre na Shopee agora!");
  });

  test("5b. mensagem com dois ou mais links usa blocos organizados", async () => {
    const text =
      "Primeiro: https://s.shopee.com.br/abc e segundo: https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM";
    const results = await processMessageLinks(text, { source: "telegram" }, async (url) => {
      if (url.includes("shopee")) return makeOutcome();
      return makeOutcome({
        ok: false,
        status: "unavailable",
        platform: "mercado_livre",
        affiliateUrl: null,
        product: null,
        message: "Conversão automática indisponível para Mercado Livre.",
      });
    });
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain("Encontrei 2 links na sua mensagem! 💜");
    expect(reply.html).toContain("Prontinho! Converti os links que consegui. 🛍️");
    expect(reply.html).toContain("📦 <b>Produto Teste</b>");
    expect(reply.html).toContain("<b>1.</b>");
    expect(reply.html).toContain("<b>2.</b>");
    expect(reply.html).not.toContain("Primeiro:");
    expect(reply.html).not.toContain("e segundo:");
  });

  test("6. mensagem contendo dois ou mais links, com sucesso e falha", async () => {
    const text =
      "Primeiro: https://s.shopee.com.br/abc e segundo: https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM";
    const calls: string[] = [];
    const results = await processMessageLinks(text, { source: "telegram" }, async (url) => {
      calls.push(url);
      if (url.includes("shopee")) return makeOutcome();
      return makeOutcome({
        ok: false,
        status: "unavailable",
        platform: "mercado_livre",
        affiliateUrl: null,
        product: null,
        message: "Conversão automática indisponível para Mercado Livre.",
      });
    });
    const reply = buildMessageReply(text, results);
    expect(calls).toHaveLength(2);
    expect(results).toHaveLength(2);
    expect(reply.html).toContain("Converti os links que consegui");
    expect(reply.html).toContain("https://s.shopee.com.br/novo");
    expect(reply.html).toContain("MLB-1234567890");
    expect(reply.html).toContain("Conversão automática indisponível para Mercado Livre.");
    expect(reply.buttonUrl).toBeNull();
  });

  test("6b. link repetido na mensagem é convertido uma só vez e aparece uma vez na resposta", async () => {
    const text = "Veja https://shopee.com.br/product/1/2 e de novo https://shopee.com.br/product/1/2";
    const calls: string[] = [];
    const results = await processMessageLinks(text, { source: "telegram" }, async (url) => {
      calls.push(url);
      return makeOutcome();
    });
    const reply = buildMessageReply(text, results);
    expect(calls).toHaveLength(1);
    expect(results).toHaveLength(1);
    expect(reply.html.match(/https:\/\/s\.shopee\.com\.br\/novo/g)?.length).toBe(1);
    expect(reply.html).not.toContain("https://shopee.com.br/product/1/2");
    expect(reply.html).not.toContain("e de novo");
  });

  test("6c. falha em um link não interrompe a conversão dos outros", async () => {
    const text = "https://shopee.com.br/product/1/2 https://shopee.com.br/product/3/4";
    const results = await processMessageLinks(text, { source: "telegram" }, async (url) => {
      if (url.includes("/1/2")) throw new Error("falha simulada");
      return makeOutcome({ affiliateUrl: "https://s.shopee.com.br/segundo" });
    });
    const reply = buildMessageReply(text, results);
    expect(results).toHaveLength(2);
    expect(reply.html).toContain("https://s.shopee.com.br/segundo");
    expect(reply.html).toContain("Não consegui converter esse link agora. Tente novamente daqui a pouco.");
    expect(reply.html).toContain("https://shopee.com.br/product/1/2");
  });

  test("7. link encurtado da Shopee é reconhecido e resolvido depois", () => {
    const found = extractUrls("Confira este achado: https://br.shp.ee/YXoE3Pto");
    expect(found).toHaveLength(1);
    expect(found[0].url).toBe("https://br.shp.ee/YXoE3Pto");
    const info = analyzeUrl("https://br.shp.ee/YXoE3Pto");
    expect(info.platform).toBe("shopee");
    expect(info.isShortener).toBe(true);
    expect(info.alreadyAffiliate).toBe(false);
  });

  test("8. link encurtado do Mercado Livre é reconhecido", async () => {
    const text = "Achado: https://meli.la/abc123";
    const info = analyzeUrl("https://meli.la/abc123");
    expect(info.platform).toBe("mercado_livre");
    expect(info.isShortener).toBe(true);
    const results = await processMessageLinks(text, { source: "telegram" }, async () =>
      makeOutcome({
        ok: false,
        status: "unavailable",
        platform: "mercado_livre",
        affiliateUrl: null,
        product: null,
        message: "Conversão automática indisponível para Mercado Livre.",
      }),
    );
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain("https://meli.la/abc123");
    expect(reply.html).toContain("Conversão automática indisponível para Mercado Livre.");
    expect(reply.html).not.toContain("Achado:");
    expect(reply.buttonUrl).toBeNull();
  });

  test("9. link já convertido é preservado", async () => {
    const info = analyzeUrl("https://s.shopee.com.br/4VfCuPCdiT");
    expect(info.alreadyAffiliate).toBe(true);
    const text = "https://s.shopee.com.br/4VfCuPCdiT";
    const results = await processMessageLinks(text, { source: "telegram" }, async () =>
      makeOutcome({
        status: "already_affiliate",
        errorCode: "ALREADY_AFFILIATE",
        affiliateUrl: "https://s.shopee.com.br/4VfCuPCdiT",
        product: null,
      }),
    );
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain("Prontinho! Seu link já está convertido. 🛍️");
    expect(reply.html).toContain("https://s.shopee.com.br/4VfCuPCdiT");
    expect(reply.buttonUrl).toBe("https://s.shopee.com.br/4VfCuPCdiT");
  });

  test("10. link inválido é rejeitado e não vira link convertido", async () => {
    expect(extractUrls("javascript:alert(1) ftp://shopee.com.br/x http://localhost:8787/admin")).toEqual([]);
    expect(parseHttpUrl("https://user:pass@shopee.com.br/product/1/2")).toBeNull();
    expect(parseHttpUrl("http://127.0.0.1:8787/admin")).toBeNull();
    expect(parseHttpUrl("not a url")).toBeNull();
    const text = "javascript:alert(1)";
    const results = await processMessageLinks(text, { source: "telegram" }, async () => makeOutcome());
    expect(results).toEqual([]);
    expect(buildMessageReply(text, results).html).toBe(NO_LINK_MESSAGE);
  });

  test("11. mensagem sem nenhum link", () => {
    expect(extractUrls("olá, tudo bem? sem link aqui")).toEqual([]);
    expect(groupMessageLinks("só texto e emojis 🎉")).toEqual([]);
    expect(buildMessageReply("olá, tudo bem?", []).html).toBe(NO_LINK_MESSAGE);
    expect(NO_LINK_MESSAGE).toContain("Não encontrei nenhum link nessa mensagem");
  });

  test("12. link de marketplace não suportado", async () => {
    const text = "Olha: https://loja-desconhecida.com.br/produto/1";
    const results = await processMessageLinks(text, { source: "telegram" }, async () =>
      makeOutcome({
        ok: false,
        status: "unsupported",
        platform: "unknown",
        errorCode: "UNKNOWN_PLATFORM",
        affiliateUrl: null,
        product: null,
        message: "Plataforma não reconhecida.",
      }),
    );
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain(UNSUPPORTED_STORE_MESSAGE);
    expect(reply.html).toContain("https://loja-desconhecida.com.br/produto/1");
    expect(reply.buttonUrl).toBeNull();
  });

  test("erro genérico usa mensagem amigável", async () => {
    const results = await processMessageLinks("https://shopee.com.br/product/1/2", { source: "telegram" }, async () =>
      makeOutcome({ ok: false, status: "error", errorCode: "INTERNAL_ERROR", affiliateUrl: null, product: null, message: "detalhe" }),
    );
    const reply = buildMessageReply("https://shopee.com.br/product/1/2", results);
    expect(reply.html).toContain(GENERIC_FAILURE_MESSAGE);
    expect(reply.buttonUrl).toBeNull();
  });

  test("título do produto é escapado no HTML", async () => {
    const text = "Oferta https://shopee.com.br/product/1/2";
    const results = await processMessageLinks(text, { source: "telegram" }, async () =>
      makeOutcome({
        product: {
          title: "Oferta <b>imperdível</b> & cia",
          price: 59.9,
          originalPrice: null,
          discountPercent: null,
          currency: "BRL",
          imageUrl: null,
          shopName: null,
        },
      }),
    );
    const reply = buildMessageReply(text, results);
    expect(reply.html).toContain("&lt;b&gt;imperdível&lt;/b&gt; &amp; cia");
    expect(reply.html).not.toContain("<b>imperdível</b>");
  });

  test("extrai links no começo, meio e fim da mensagem", () => {
    const text =
      "início https://shopee.com.br/product/1/2 meio https://www.amazon.com.br/dp/B09B2SBHQK fim https://www.magazineluiza.com.br/fone/p/12345678/ea/eaau/";
    const found = extractUrls(text);
    expect(found.map((item) => analyzeUrl(item.url).platform)).toEqual(["shopee", "amazon", "magalu"]);
  });
});

describe("cores por marketplace e reação", () => {
  test("Shopee usa cor laranja (🧡) e Mercado Livre usa amarelo (💛) no texto e na reação", async () => {
    const shopeeText = "https://shopee.com.br/product/1/2";
    const shopeeResults = await processMessageLinks(shopeeText, { source: "telegram" }, async () => makeOutcome());
    const shopeeReply = buildMessageReply(shopeeText, shopeeResults);
    expect(shopeeReply.html).toContain("🧡 Prontinho! Seu link já está convertido. 🛍️");
    expect(shopeeReply.html).toContain("🧡 <b>Seu link:</b>");
    expect(reactionEmojiForResults(shopeeResults)).toBe("🧡");

    const mlText = "https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM";
    const mlResults = await processMessageLinks(mlText, { source: "telegram" }, async () =>
      makeOutcome({
        platform: "mercado_livre",
        canonicalKey: "mercado_livre:MLB1234567890",
        affiliateUrl: "https://meli.la/gerado123",
        product: null,
      }),
    );
    const mlReply = buildMessageReply(mlText, mlResults);
    expect(mlReply.html).toContain("💛 Prontinho! Seu link já está convertido. 🛍️");
    expect(mlReply.html).toContain("💛 <b>Seu link:</b>");
    expect(reactionEmojiForResults(mlResults)).toBe("💛");
  });

  test("mensagem com links de marketplaces diferentes não reage com uma cor só", async () => {
    const text = "https://shopee.com.br/product/1/2 https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM";
    const results = await processMessageLinks(text, { source: "telegram" }, async (url) =>
      url.includes("shopee")
        ? makeOutcome()
        : makeOutcome({
            platform: "mercado_livre",
            canonicalKey: "mercado_livre:MLB1234567890",
            affiliateUrl: "https://meli.la/gerado123",
          }),
    );
    expect(reactionEmojiForResults(results)).toBeNull();
  });
});
