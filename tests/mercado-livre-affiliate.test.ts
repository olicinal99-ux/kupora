import { describe, expect, test } from "bun:test";
import {
  createMercadoLivreAffiliateLink,
  parseAffiliateCookies,
  testMercadoLivreAffiliateConfig,
  validateAffiliateTag,
} from "../src/marketplaces/mercado-livre-affiliate";

const COOKIES = JSON.stringify([{ name: "ssid", value: "cookie-secreto-xyz" }, { name: "_csrf", value: "csrf-cookie" }]);
const PRODUCT_URL = "https://produto.mercadolivre.com.br/MLB-1234567890-fone-_JM";

describe("Mercado Livre Afiliados - configuração e validação", () => {
  test("cookies JSON válidos são lidos como name/value", () => {
    expect(parseAffiliateCookies(COOKIES)).toEqual([
      { name: "ssid", value: "cookie-secreto-xyz" },
      { name: "_csrf", value: "csrf-cookie" },
    ]);
  });

  test("cookies inválidos ou vazios falham sem expor valores", () => {
    for (const raw of ["", "{}", "[]", "[\"x\"]", JSON.stringify([{ name: "ssid", value: "texto-secreto" }]).replace("ssid", "")]) {
      let message = "";
      try {
        parseAffiliateCookies(raw);
      } catch (error: any) {
        message = error.message;
      }
      if (raw) expect(message.length).toBeGreaterThan(0);
      expect(message).not.toContain("texto-secreto");
    }
  });

  test("tag vazia ou com espaços é rejeitada", () => {
    expect(() => validateAffiliateTag("")).toThrow();
    expect(() => validateAffiliateTag("tag com espaco")).toThrow();
    expect(validateAffiliateTag("  minha-tag-123  ")).toBe("minha-tag-123");
  });

  test("teste de configuração informa cookies e não mostra o valor", () => {
    const result = testMercadoLivreAffiliateConfig({ tag: "minha-tag", cookiesJson: COOKIES });
    expect(result.status).toBe("limited");
    expect(result.message).toContain("2 cookie(s)");
    expect(result.message).not.toContain("cookie-secreto-xyz");
    expect(result.message).not.toContain("csrf-cookie");
  });
});

describe("Mercado Livre Afiliados - geração de link", () => {
  test("link comum é enviado ao provider com tag e cookies e retorna o link curto", async () => {
    let received: any = null;
    let providerOptions: any = null;
    const result = await createMercadoLivreAffiliateLink(
      { tag: "minha-tag", cookiesJson: COOKIES },
      PRODUCT_URL,
      {
        timeoutMs: 1000,
        providerFactory: (options) => {
          providerOptions = options;
          return {
            async createAffiliateUrl(url: string) {
              received = url;
              return "https://meli.la/afiliado123";
            },
          };
        },
      },
    );
    expect(result).toBe("https://meli.la/afiliado123");
    expect(received).toBe(PRODUCT_URL);
    expect(providerOptions.tag).toBe("minha-tag");
    expect(providerOptions.cookies).toHaveLength(2);
  });

  test("link curto meli.la é expandido antes de gerar o link", async () => {
    let expandedTarget = "";
    let received = "";
    const result = await createMercadoLivreAffiliateLink(
      { tag: "minha-tag", cookiesJson: COOKIES },
      "https://meli.la/abc123",
      {
        timeoutMs: 1000,
        resolveShort: async (url) => {
          expandedTarget = url;
          return PRODUCT_URL;
        },
        providerFactory: () => ({
          async createAffiliateUrl(url: string) {
            received = url;
            return "https://meli.la/afiliado456";
          },
        }),
      },
    );
    expect(expandedTarget).toBe("https://meli.la/abc123");
    expect(received).toBe(PRODUCT_URL);
    expect(result).toBe("https://meli.la/afiliado456");
  });

  test("link meli.la que cai em account-verification usa o destino real do parâmetro go", async () => {
    let received = "";
    const result = await createMercadoLivreAffiliateLink(
      { tag: "minha-tag", cookiesJson: COOKIES },
      "https://meli.la/26B2Mov",
      {
        timeoutMs: 1000,
        resolveShort: async () =>
          "https://www.mercadolivre.com.br/gz/account-verification?go=https%3A%2F%2Fwww.mercadolivre.com.br%2Fup%2FMLBU2260844332%3Fmatt_tool%3D38524122%26pdp_filters%3Ditem_id%253AMLB4051231196&tid=abc",
        providerFactory: () => ({
          async createAffiliateUrl(url: string) {
            received = url;
            return "https://meli.la/1EGS9Jd";
          },
        }),
      },
    );
    expect(received).toBe("https://www.mercadolivre.com.br/up/MLBU2260844332?matt_tool=38524122&pdp_filters=item_id%3AMLB4051231196");
    expect(result).toBe("https://meli.la/1EGS9Jd");
  });

  test("link curto que não leva ao Mercado Livre é rejeitado", async () => {
    await expect(
      createMercadoLivreAffiliateLink(
        { tag: "minha-tag", cookiesJson: COOKIES },
        "https://meli.la/malicioso",
        { resolveShort: async () => "https://exemplo.com/produto", providerFactory: () => ({ createAffiliateUrl: async () => "https://meli.la/x" }) },
      ),
    ).rejects.toThrow();
  });

  for (const badOutput of ["", "https://exemplo.com/afiliado", PRODUCT_URL, "javascript:alert(1)", "http://meli.la/inseguro"]) {
    test(`resultado inválido do provider é rejeitado: ${badOutput || "(vazio)"}`, async () => {
      let error: any = null;
      try {
        await createMercadoLivreAffiliateLink(
          { tag: "minha-tag", cookiesJson: COOKIES },
          PRODUCT_URL,
          { providerFactory: () => ({ createAffiliateUrl: async () => badOutput }) },
        );
      } catch (caught) {
        error = caught;
      }
      expect(error).not.toBeNull();
      expect(error.code).toBe("ML_AFFILIATE_INVALID_RESULT");
    });
  }

  test("sessão expirada (401) informa renovar cookies e não copia o corpo da resposta", async () => {
    const secretBody = "unauthorized cookie-secreto-xyz";
    let error: any = null;
    try {
      await createMercadoLivreAffiliateLink(
        { tag: "minha-tag", cookiesJson: COOKIES },
        PRODUCT_URL,
        {
          providerFactory: () => ({
            async createAffiliateUrl() {
              throw new Error(`Failed to create Mercado Livre affiliate URL: 401 ${secretBody}`);
            },
          }),
        },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).not.toBeNull();
    expect(error.code).toBe("ML_AFFILIATE_AUTH");
    expect(error.userMessage).toContain("Renove os cookies");
    expect(String(error.userMessage)).not.toContain("cookie-secreto-xyz");
    expect(String(error.message)).not.toContain("cookie-secreto-xyz");
  });

  test("produto encerrado (400) informa que o produto está indisponível, não que os cookies expiraram", async () => {
    let error: any = null;
    try {
      await createMercadoLivreAffiliateLink(
        { tag: "minha-tag", cookiesJson: COOKIES },
        PRODUCT_URL,
        {
          providerFactory: () => ({
            async createAffiliateUrl() {
              throw new Error(
                'Failed to create Mercado Livre affiliate URL: 400 {"error":{"message":"The article must be active, status: closed","error_code":"4004"}}',
              );
            },
          }),
        },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).not.toBeNull();
    expect(error.code).toBe("ML_AFFILIATE_PRODUCT_UNAVAILABLE");
    expect(error.userMessage).toContain("produto está encerrado");
    expect(error.userMessage).not.toContain("cookies");
  });

  test("excesso de requisições (429) usa mensagem amigável", async () => {
    await expect(
      createMercadoLivreAffiliateLink(
        { tag: "minha-tag", cookiesJson: COOKIES },
        PRODUCT_URL,
        {
          providerFactory: () => ({
            async createAffiliateUrl() {
              throw new Error("Failed to create Mercado Livre affiliate URL: 429 too many requests");
            },
          }),
        },
      ),
    ).rejects.toMatchObject({ code: "ML_AFFILIATE_RATE_LIMIT" });
  });

  test("indisponibilidade de rede usa mensagem amigável", async () => {
    await expect(
      createMercadoLivreAffiliateLink(
        { tag: "minha-tag", cookiesJson: COOKIES },
        PRODUCT_URL,
        {
          providerFactory: () => ({
            async createAffiliateUrl() {
              throw new TypeError("fetch failed");
            },
          }),
        },
      ),
    ).rejects.toMatchObject({ code: "ML_AFFILIATE_UNAVAILABLE" });
  });

  test("tempo esgotado usa mensagem amigável", async () => {
    await expect(
      createMercadoLivreAffiliateLink(
        { tag: "minha-tag", cookiesJson: COOKIES },
        PRODUCT_URL,
        {
          timeoutMs: 10,
          providerFactory: () => ({
            createAffiliateUrl: () => new Promise(() => {}),
          }),
        },
      ),
    ).rejects.toMatchObject({ code: "ML_AFFILIATE_TIMEOUT" });
  });

  test("link de outro domínio é rejeitado antes de chamar o provider", async () => {
    let called = false;
    await expect(
      createMercadoLivreAffiliateLink(
        { tag: "minha-tag", cookiesJson: COOKIES },
        "https://shopee.com.br/product/1/2",
        {
          providerFactory: () => ({
            async createAffiliateUrl() {
              called = true;
              return "https://meli.la/x";
            },
          }),
        },
      ),
    ).rejects.toMatchObject({ code: "ML_AFFILIATE_INVALID_URL" });
    expect(called).toBe(false);
  });
});
