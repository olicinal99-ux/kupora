import type { PlatformId } from "../urls";

export type IntegrationId = PlatformId | "telegram";

export interface IntegrationField {
  key: string;
  label: string;
  type: "text" | "secret" | "select";
  requiredForTest?: boolean;
  placeholder?: string;
  help?: string;
  options?: string[];
}

export interface IntegrationDefinition {
  id: IntegrationId;
  name: string;
  kind: "marketplace" | "telegram";
  description: string;
  limitation?: string;
  fields: IntegrationField[];
  requiredForTest: string[];
  requiredForConversion: string[];
  docs?: { label: string; url: string };
}

export const INTEGRATION_DEFS: IntegrationDefinition[] = [
  {
    id: "mercado_livre",
    name: "Mercado Livre",
    kind: "marketplace",
    description: "Mercado Livre Afiliados (tag + cookies da própria conta) e conexão Celx para gestão de vendas.",
    limitation:
      "A geração de links de afiliado do Mercado Livre usa o programa Mercado Livre Afiliados com a sua tag e os cookies da sua sessão (pacote @afilimax/mercado-livre-provider). Se a sessão expirar, renove os cookies no Render. O OAuth do Mercado Livre continua separado e é usado só para vendedor. A conexão Celx gerencia vendas e não gera links.",
    fields: [
      { key: "apiBase", label: "API base (Celx)", type: "text", placeholder: "https://celx.com.br/api/v1" },
      { key: "mcpUrl", label: "MCP (Celx)", type: "text", placeholder: "https://celx.com.br/mcp" },
      {
        key: "apiToken",
        label: "Token da API REST (Celx)",
        type: "secret",
        help: "Fornecido pela Celx. Neste token a API REST respondeu 403 (recurso do plano Pro). Não é usado para converter links.",
      },
      {
        key: "mcpAccessToken",
        label: "Access Token MCP (Celx)",
        type: "secret",
        requiredForTest: true,
        help: "Usado para testar a conexão MCP de gestão de vendas.",
      },
      { key: "clientId", label: "Client ID (OAuth vendedor)", type: "text" },
      { key: "clientSecret", label: "Client Secret (OAuth vendedor)", type: "secret" },
      { key: "refreshToken", label: "Refresh Token (OAuth vendedor)", type: "secret" },
      {
        key: "affiliateTag",
        label: "Tag de afiliado (Mercado Livre Afiliados)",
        type: "text",
        requiredForTest: true,
        placeholder: "Sua tag no programa de afiliados",
        help: "Tag da sua conta no Mercado Livre Afiliados. Também pode vir de ML_AFFILIATE_TAG.",
      },
      {
        key: "cookiesJson",
        label: "Cookies de sessão (JSON)",
        type: "secret",
        requiredForTest: true,
        help: "Lista JSON de cookies da sua sessão autenticada no Mercado Livre Afiliados. Fica cifrada, nunca é exibida em logs, status ou mensagens. Também pode vir de ML_AFFILIATE_COOKIES_JSON.",
      },
    ],
    requiredForTest: ["affiliateTag", "cookiesJson"],
    requiredForConversion: ["affiliateTag", "cookiesJson"],
    docs: { label: "Celx MCP", url: "https://mcp.celx.com.br/" },
  },
  {
    id: "shopee",
    name: "Shopee",
    kind: "marketplace",
    description: "API oficial do Shopee Afiliados (GraphQL). Consulta produtos e gera links curtos com rastreamento.",
    fields: [
      { key: "appId", label: "AppID", type: "text", requiredForTest: true, placeholder: "Seu AppID do Shopee Afiliados" },
      {
        key: "appSecret",
        label: "App Secret",
        type: "secret",
        requiredForTest: true,
        help: "Chave secreta do painel Shopee Afiliados. Usada para assinar as chamadas SHA256. Nunca é exibida em logs.",
      },
      { key: "affiliateId", label: "ID de afiliado (informativo)", type: "text", help: "A atribuição da Shopee usa o AppID. Este campo fica só para consulta." },
    ],
    requiredForTest: ["appId", "appSecret"],
    requiredForConversion: ["appId", "appSecret"],
    docs: { label: "Shopee Afiliados - Open API", url: "https://open-api.affiliate.shopee.com.br/explorer" },
  },
  {
    id: "amazon",
    name: "Amazon",
    kind: "marketplace",
    description: "Amazon Creators API (sucessora da PA-API 5.0). Gera o link de associado a partir do ASIN do produto.",
    limitation:
      "A PA-API 5.0 foi descontinuada. O módulo usa a Creators API, que exige Client ID, Client Secret e Partner Tag aprovados no Amazon Associados. Sem essas credenciais, a Amazon fica aguardando configuração.",
    fields: [
      { key: "clientId", label: "Client ID (Creators API)", type: "text", requiredForTest: true, help: "Client ID gerado no Amazon Associados > Creators API." },
      { key: "clientSecret", label: "Client Secret (Creators API)", type: "secret", requiredForTest: true },
      { key: "partnerTag", label: "Partner Tag (ID de associado)", type: "text", requiredForTest: true, placeholder: "seu-tag-20" },
      {
        key: "credentialVersion",
        label: "Versão da credencial",
        type: "select",
        requiredForTest: true,
        options: ["3.1", "3.2", "3.3"],
        help: "3.1 = América do Norte (inclui Brasil); 3.2 = Europa; 3.3 = Ásia-Pacífico.",
      },
      {
        key: "marketplace",
        label: "Marketplace",
        type: "select",
        requiredForTest: true,
        options: ["www.amazon.com.br", "amazon.com.br"],
        help: "Use o valor indicado no portal de credenciais da Amazon.",
      },
    ],
    requiredForTest: ["clientId", "clientSecret", "partnerTag", "credentialVersion", "marketplace"],
    requiredForConversion: ["clientId", "clientSecret", "partnerTag", "credentialVersion", "marketplace"],
    docs: { label: "Amazon Creators API", url: "https://affiliate-program.amazon.com/creatorsapi/docs/en-us/get-started/using-curl" },
  },
  {
    id: "magalu",
    name: "Magalu",
    kind: "marketplace",
    description: "Reconhecimento de links do Magazine Luiza e de vitrines de afiliado.",
    limitation:
      "O Magalu não oferece API pública de afiliados para gerar links automaticamente. Links de vitrine (magazinevoce.com.br) e onelink já são reconhecidos como afiliados; links comuns do site não são convertidos. Nenhum link é simulado.",
    fields: [
      {
        key: "affiliateId",
        label: "ID de afiliado / lojinha (informativo)",
        type: "text",
        help: "Guardado apenas para referência. Não é usado para gerar links.",
      },
    ],
    requiredForTest: [],
    requiredForConversion: [],
    docs: { label: "Influenciador Magalu", url: "https://www.magazinevoce.com.br/" },
  },
  {
    id: "telegram",
    name: "Telegram",
    kind: "telegram",
    description: "Bot individual @kupora_bot. Recebe links, responde com o link convertido e aceita comandos administrativos.",
    limitation:
      "O MCP conectado ao Freebuff confirma o bot (@kupora_bot), mas não entrega atualizações contínuas para um servidor externo. Para o bot rodar 24h, informe o token do bot gerado no @BotFather. O token fica cifrado no servidor.",
    fields: [
      {
        key: "botToken",
        label: "Token do bot (@BotFather)",
        type: "secret",
        requiredForTest: true,
        help: "Formato 123456:ABC... Gerado em @BotFather > /mybots > @kupora_bot > API Token.",
      },
      { key: "botUsername", label: "Username do bot", type: "text", placeholder: "kupora_bot" },
    ],
    requiredForTest: ["botToken"],
    requiredForConversion: [],
    docs: { label: "BotFather", url: "https://t.me/BotFather" },
  },
];

export function getIntegrationDef(id: string): IntegrationDefinition | undefined {
  return INTEGRATION_DEFS.find((item) => item.id === id);
}

export const MARKETPLACE_IDS: PlatformId[] = ["shopee", "amazon", "mercado_livre", "magalu"];

export const PLATFORM_LABELS: Record<PlatformId | "unknown", string> = {
  mercado_livre: "Mercado Livre",
  shopee: "Shopee",
  amazon: "Amazon",
  magalu: "Magalu",
  unknown: "Desconhecida",
};
