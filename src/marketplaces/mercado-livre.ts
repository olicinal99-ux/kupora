import { httpRequest, IntegrationError } from "../http";

export interface MercadoLivreTestValues {
  mcpUrl: string;
  mcpAccessToken: string;
}

/**
 * Verifica a conexão Celx via MCP (tools/list). A conexão é de gestão de vendas;
 * não existe ferramenta de geração de links de afiliados, então o status é "limited".
 */
export async function testMercadoLivre(values: MercadoLivreTestValues): Promise<{ status: "limited"; message: string }> {
  const mcpUrl = values.mcpUrl?.trim() || "https://celx.com.br/mcp";
  let parsed: URL;
  try {
    parsed = new URL(mcpUrl);
    if (parsed.protocol !== "https:") throw new Error("https obrigatório");
  } catch {
    throw new IntegrationError("CELX_INVALID_URL", "A URL do MCP da Celx é inválida. Use https://celx.com.br/mcp.");
  }
  if (!values.mcpAccessToken) {
    throw new IntegrationError("CELX_NOT_CONFIGURED", "Informe o Access Token MCP da Celx.");
  }
  const result = await httpRequest(
    "celx",
    parsed.toString(),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${values.mcpAccessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    },
    { timeoutMs: 15_000 },
  );

  if (result.status === 401 || result.status === 403) {
    throw new IntegrationError("CELX_AUTH", "O token MCP da Celx foi recusado. Atualize o Access Token MCP no painel.", `HTTP ${result.status}`, result.status);
  }
  const tools = result.data?.result?.tools;
  if (!result.ok || !Array.isArray(tools)) {
    throw new IntegrationError("CELX_API_ERROR", "O MCP da Celx não respondeu como esperado.", `HTTP ${result.status}`, result.status);
  }
  const names = tools.map((tool: any) => String(tool?.name ?? "")).filter(Boolean);
  const hasAffiliateTool = names.some((name: string) => /afiliad|affiliate|shortlink|linkbuilder/i.test(name));
  if (hasAffiliateTool) {
    return {
      status: "limited",
      message: `MCP Celx conectado (${names.length} ferramentas). Existe ferramenta de links, mas o adaptador de conversão do Mercado Livre ainda não foi validado para ela; nenhum link será gerado sem validação.`,
    };
  }
  return {
    status: "limited",
    message: `Conexão Celx MCP ativa (${names.length} ferramentas de gestão de vendas). Nenhuma ferramenta de geração de link de afiliado foi encontrada. A conversão automática do Mercado Livre fica indisponível.`,
  };
}
