import { describe, expect, test } from "bun:test";
import { analyzeUrl, extractFirstUrl, parseHttpUrl } from "../src/urls";

describe("detecção de plataformas", () => {
  test("Shopee produto por /product/shop/item", () => {
    const info = analyzeUrl("https://shopee.com.br/product/1396355892/22494456015?sp_atk=abc");
    expect(info.platform).toBe("shopee");
    expect(info.shopId).toBe("1396355892");
    expect(info.itemId).toBe("22494456015");
    expect(info.canonicalKey).toBe("shopee:1396355892:22494456015");
    expect(info.alreadyAffiliate).toBe(false);
  });

  test("Shopee produto por -i.shop.item", () => {
    const info = analyzeUrl("https://shopee.com.br/Fone-Bluetooth-i.123456.789012");
    expect(info.platform).toBe("shopee");
    expect(info.canonicalKey).toBe("shopee:123456:789012");
  });

  test("Shopee link curto de afiliado s.shopee.com.br é reconhecido e preservado", () => {
    const info = analyzeUrl("https://s.shopee.com.br/4VfCuPCdiT");
    expect(info.platform).toBe("shopee");
    expect(info.alreadyAffiliate).toBe(true);
    expect(info.isShortener).toBe(false);
    expect(analyzeUrl("https://s.shopee.com.br/gSUHb2QKN?share_channel_code=1").alreadyAffiliate).toBe(true);
  });

  test("Shopee br.shp.ee é link de compartilhamento e precisa ser resolvido", () => {
    const info = analyzeUrl("https://br.shp.ee/BYUoGyoi");
    expect(info.platform).toBe("shopee");
    expect(info.alreadyAffiliate).toBe(false);
    expect(info.isShortener).toBe(true);
  });

  test("destino de br.shp.ee com utm_content comum não é confundido com afiliado", () => {
    const info = analyzeUrl("https://shopee.com.br/product/407837747/45520990908?d_id=dafea&uls_trackid=abc&utm_content=xyz");
    expect(info.platform).toBe("shopee");
    expect(info.alreadyAffiliate).toBe(false);
    expect(info.canonicalKey).toBe("shopee:407837747:45520990908");
  });

  test("Shopee URL com utm_medium=affiliates é reconhecida como já afiliada", () => {
    const info = analyzeUrl("https://shopee.com.br/product/1/2?utm_medium=affiliates&utm_source=an_123&mmp_pid=an_123");
    expect(info.alreadyAffiliate).toBe(true);
  });

  test("Mercado Livre por ID MLB", () => {
    const info = analyzeUrl("https://produto.mercadolivre.com.br/MLB-1234567890-fone-bluetooth-_JM");
    expect(info.platform).toBe("mercado_livre");
    expect(info.canonicalKey).toBe("ml:MLB1234567890");
  });

  test("Mercado Livre link curto meli.la é marcado para resolução", () => {
    const info = analyzeUrl("https://meli.la/abc123");
    expect(info.platform).toBe("mercado_livre");
    expect(info.isShortener).toBe(true);
  });

  test("Amazon ASIN em /dp/", () => {
    const info = analyzeUrl("https://www.amazon.com.br/Echo-Dot-Preto/dp/B09B2SBHQK/ref=sr_1_1?keywords=echo");
    expect(info.platform).toBe("amazon");
    expect(info.asin).toBe("B09B2SBHQK");
    expect(info.canonicalKey).toBe("amazon:B09B2SBHQK");
    expect(info.alreadyAffiliate).toBe(false);
  });

  test("Amazon link com tag é reconhecido como já afiliado", () => {
    const info = analyzeUrl("https://www.amazon.com.br/dp/B09B2SBHQK?tag=minha-tag-20");
    expect(info.alreadyAffiliate).toBe(true);
  });

  test("Amazon caminho comum com 10 letras não vira ASIN", () => {
    const info = analyzeUrl("https://www.amazon.com.br/avaliacoes/produto");
    expect(info.asin).toBeUndefined();
    expect(info.canonicalKey).toBeNull();
  });

  test("Magalu link comum não é marcado como afiliado", () => {
    const info = analyzeUrl("https://www.magazineluiza.com.br/fone-bluetooth/p/12345678/ea/eaau/");
    expect(info.platform).toBe("magalu");
    expect(info.alreadyAffiliate).toBe(false);
    expect(info.canonicalKey).toBe("magalu:magazineluiza.com.br/fone-bluetooth/p/12345678/ea/eaau");
  });

  test("Magalu vitrine e onelink são reconhecidos como já afiliados", () => {
    expect(analyzeUrl("https://www.magazinevoce.com.br/minhaloja/produto/p/123/").alreadyAffiliate).toBe(true);
    expect(analyzeUrl("https://magazineluiza.onelink.me/589508454/71te3i2t").alreadyAffiliate).toBe(true);
  });

  test("loja desconhecida não é reconhecida", () => {
    const info = analyzeUrl("https://loja-exemplo.com.br/produto/123");
    expect(info.platform).toBe("unknown");
    expect(info.canonicalKey).toBeNull();
  });
});

describe("extração e validação de URL", () => {
  test("extrai URL com pontuação no final", () => {
    expect(extractFirstUrl("Olha esse link: https://shopee.com.br/product/1/2. Valeu!")).toBe("https://shopee.com.br/product/1/2");
  });

  test("extrai domínio conhecido sem esquema", () => {
    expect(extractFirstUrl("shopee.com.br/product/1/2")).toBe("https://shopee.com.br/product/1/2");
  });

  test("não extrai link de texto comum", () => {
    expect(extractFirstUrl("olá, tudo bem?")).toBeNull();
  });

  test("rejeita esquemas e URLs sem host público", () => {
    expect(parseHttpUrl("javascript:alert(1)")).toBeNull();
    expect(parseHttpUrl("ftp://shopee.com.br/produto")).toBeNull();
    expect(parseHttpUrl("http://localhost:8787/admin")).toBeNull();
    expect(parseHttpUrl("https://user:pass@shopee.com.br/product/1/2")).toBeNull();
  });
});
