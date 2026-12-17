/** O Magalu não oferece API pública de afiliados confirmada. Não simulamos conversão. */
export async function testMagalu(): Promise<{ status: "limited"; message: string }> {
  return {
    status: "limited",
    message:
      "Magalu sem API pública de afiliados. Links de vitrine (magazinevoce.com.br) e onelink são reconhecidos como já afiliados; links comuns do site não são convertidos.",
  };
}
