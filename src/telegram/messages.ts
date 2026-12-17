import { escapeHtml as esc, formatBRL, truncate } from "../format";
import { listPublicIntegrations } from "../services/integrations";
import { countUsers } from "../services/users";
import { getStats } from "../services/stats";
import { getAdminTelegramIds, getRuntimeSettings } from "../settings";
import { PLATFORM_LABELS } from "../integrations/catalog";
import type { ConversionOutcome } from "../types";
import type { BotState, BotStatus } from "./types";

export function formatOutcome(outcome: ConversionOutcome): { html: string; buttonUrl: string | null; buttonText?: string } {
  const platformLabel = PLATFORM_LABELS[outcome.platform] ?? "a loja";
  const url = outcome.affiliateUrl;

  if (outcome.status === "success" && url) {
    const title = outcome.product?.title ? truncate(outcome.product.title, 140) : `Produto na ${platformLabel}`;
    const price = formatBRL(outcome.product?.price ?? null, outcome.product?.currency ?? "BRL");
    const lines: string[] = ["✅ <b>Link de afiliado pronto!</b>", "", `📦 <b>${esc(title)}</b>`];
    if (price) lines.push(`💰 ${esc(price)}`);
    if (outcome.product?.discountPercent && outcome.product.discountPercent > 0) {
      lines.push(`🏷️ Desconto informado: ${esc(outcome.product.discountPercent)}%`);
    }
    const shopLine = [outcome.product?.shopName, platformLabel].filter(Boolean).join(" • ");
    if (shopLine) lines.push(`🛍️ ${esc(shopLine)}`);
    lines.push(`🏪 Loja: <b>${esc(platformLabel)}</b>`);
    if (outcome.reused) lines.push("♻️ Link já gerado recentemente para este produto; reaproveitado para evitar duplicidade.");
    lines.push("", "🔗 <b>Seu link de afiliado:</b>", esc(url), "", "<i>Contém link de afiliado.</i>");
    return { html: lines.join("\n"), buttonUrl: url, buttonText: "🔗 Abrir link de afiliado" };
  }

  if (outcome.status === "already_affiliate" && url) {
    const lines = [
      "🔗 <b>Este link já é um link de afiliado.</b>",
      "",
      esc(outcome.message),
      "",
      esc(url),
      "",
      "<i>O link foi mantido sem alterações.</i>",
    ];
    return { html: lines.join("\n"), buttonUrl: url, buttonText: "🔗 Abrir link" };
  }

  const prefix = outcome.status === "unavailable" || outcome.status === "not_configured" ? "⚠️" : "❌";
  const lines = [`${prefix} <b>Não foi possível gerar o link</b>`, "", esc(outcome.message)];
  if (outcome.errorCode) lines.push("", `<i>Código: ${esc(outcome.errorCode)}</i>`);
  return { html: lines.join("\n"), buttonUrl: null };
}

export function publicWelcome(isAdmin: boolean): string {
  const lines = [
    "👋 <b>Olá! Eu sou o Kupora.</b>",
    "",
    "Envie o link de um produto e eu gero o link de afiliado para você.",
    "",
    "✅ Conversão automática ativa: <b>Shopee</b>",
    "🕒 Aguardando credenciais: <b>Amazon</b>",
    "ℹ️ Mercado Livre e Magalu: sem API pública de afiliados nesta versão. Eu aviso quando o link não puder ser convertido.",
    "",
    "Não precisa de cadastro nem senha. Basta enviar o link.",
    "",
    "Use /help para ver os comandos.",
  ];
  if (isAdmin) lines.push("", "🔐 Você é administrador autorizado. Os comandos administrativos aparecem em /help.");
  return lines.join("\n");
}

export function publicHelp(isAdmin: boolean): string {
  const lines = [
    "📌 <b>Como usar o Kupora</b>",
    "",
    "1. Copie o link do produto.",
    "2. Envie aqui no chat.",
    "3. Receba o link de afiliado confirmado pela API da loja.",
    "",
    "<b>Comandos</b>",
    "/start — Iniciar o bot",
    "/help — Esta ajuda",
    "/sobre — Conhecer o Kupora",
    "/suporte — Informações de suporte",
    "/id — Mostrar seu ID do Telegram",
    "",
    "Envie apenas um link por mensagem.",
  ];
  if (isAdmin) {
    lines.push(
      "",
      "<b>Administração</b>",
      "/status — Status do bot e das integrações",
      "/link &lt;url&gt; — Converter um link (teste)",
      "/marketplaces — Estado das integrações",
      "/config — Configurações atuais",
      "/pausar — Pausar o atendimento a usuários",
      "/retomar — Retomar o atendimento",
      "/historico — Últimas publicações/conversões",
      "/estatisticas — Estatísticas dos últimos 7 e 30 dias",
      "/testar — Testar integrações",
      "/oferta e /buscar — Reservados para a V2 (canal de ofertas)",
    );
  }
  return lines.join("\n");
}

export function adminConfigText(): string {
  const settings = getRuntimeSettings();
  const admins = getAdminTelegramIds();
  return [
    "⚙️ <b>Configuração atual do Kupora</b>",
    "",
    `Atendimento: <b>${settings.paused ? "pausado" : "ativo"}</b>`,
    `Limite por usuário: <b>${settings.rateLimitPerHour}</b> links por hora`,
    `Reaproveitamento de links: <b>${settings.dedupeHours}</b> horas`,
    `Administradores no Telegram: <code>${esc(admins.join(", ") || "nenhum")}</code>`,
    "",
    "O Kupora roda somente como bot. Configure as credenciais e os administradores pelas variáveis de ambiente do servidor: TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME, SHOPEE_APP_ID, SHOPEE_APP_SECRET e ADMIN_TELEGRAM_IDS.",
  ].join("\n");
}

export function stateLabel(value: BotState): string {
  switch (value) {
    case "running":
      return "rodando";
    case "error":
      return "com erro";
    case "not_configured":
      return "aguardando token";
    case "disabled":
      return "desativado";
    default:
      return "parado";
  }
}

export function adminStatusText(status: BotStatus): string {
  const settings = getRuntimeSettings();
  const users = countUsers();
  const stats24 = getStats(1);
  const stats30 = getStats(30);
  const integrations = listPublicIntegrations();
  const lines = [
    "📊 <b>Kupora — status</b>",
    "",
    `Atendimento: <b>${settings.paused ? "pausado" : "ativo"}</b>`,
    `Bot: <b>${esc(status.username)}</b> — ${esc(stateLabel(status.state))}`,
    `Usuários: <b>${users.total}</b> (${users.blocked} bloqueado(s))`,
    "",
    "<b>Últimas 24h</b>",
    `Pedidos: ${stats24.totals.requests} • Links novos: ${stats24.totals.uniqueSuccess} • Reaproveitados: ${stats24.totals.reused}`,
    `Já afiliados: ${stats24.totals.alreadyAffiliate} • Falhas: ${stats24.totals.failed} • Indisponíveis: ${stats24.totals.unavailable}`,
    "",
    "<b>Integrações</b>",
  ];
  for (const integration of integrations) {
    lines.push(`• ${esc(integration.name)}: <b>${esc(integration.statusLabel)}</b>`);
  }
  if (stats30.totals.successRate !== null) lines.push("", `Taxa de sucesso (30 dias): <b>${stats30.totals.successRate}%</b>`);
  return lines.join("\n");
}
