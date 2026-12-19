import { escapeHtml as esc, formatBRL, truncate } from "../format";
import { listPublicIntegrations } from "../services/integrations";
import { countUsers } from "../services/users";
import { getStats } from "../services/stats";
import { getAdminTelegramIds, getRuntimeSettings } from "../settings";
import { PLATFORM_LABELS } from "../integrations/catalog";
import type { ConversionOutcome } from "../types";
import type { MessageLinkResult } from "../services/message-flow";
import type { BotState, BotStatus } from "./types";

export const NO_LINK_MESSAGE = "Não encontrei nenhum link nessa mensagem. Envie um link de produto para eu converter!";
export const UNSUPPORTED_STORE_MESSAGE = "Ainda não consigo converter links dessa loja.";
export const GENERIC_FAILURE_MESSAGE = "Não consegui converter esse link agora. Tente novamente daqui a pouco.";

export interface MessageReply {
  html: string;
  buttonUrl: string | null;
}

function convertedOutcome(outcome: ConversionOutcome | null): ConversionOutcome | null {
  if (!outcome) return null;
  if ((outcome.status === "success" || outcome.status === "already_affiliate") && outcome.affiliateUrl) return outcome;
  return null;
}

function isConverted(result: MessageLinkResult): boolean {
  return convertedOutcome(result.outcome) !== null;
}

function friendlyFailure(result: MessageLinkResult): string {
  if (!result.outcome) return result.failure || GENERIC_FAILURE_MESSAGE;
  switch (result.outcome.status) {
    case "unsupported":
      return UNSUPPORTED_STORE_MESSAGE;
    case "error":
      return GENERIC_FAILURE_MESSAGE;
    case "unavailable":
    case "not_configured":
    case "not_found":
    case "invalid":
      return result.outcome.message || GENERIC_FAILURE_MESSAGE;
    default:
      return GENERIC_FAILURE_MESSAGE;
  }
}

function formatProductLines(outcome: ConversionOutcome): string[] {
  const platformLabel = PLATFORM_LABELS[outcome.platform] ?? "a loja";
  const lines: string[] = [];
  const title = outcome.product?.title ? truncate(outcome.product.title, 140) : null;
  if (title) lines.push(`🛍️ <b>${esc(title)}</b>`);
  const price = formatBRL(outcome.product?.price ?? null, outcome.product?.currency ?? "BRL");
  if (price) lines.push(`💰 ${esc(price)}`);
  if (outcome.product?.discountPercent && outcome.product.discountPercent > 0) {
    lines.push(`🏷️ Desconto informado: ${esc(outcome.product.discountPercent)}%`);
  }
  const shopLine = [outcome.product?.shopName, platformLabel].filter(Boolean).join(" • ");
  if (shopLine) lines.push(`🏪 ${esc(shopLine)}`);
  return lines;
}

function formatConvertedBlock(outcome: ConversionOutcome): string {
  const url = outcome.affiliateUrl!;
  if (outcome.status === "already_affiliate") {
    return `🔗 <b>Link já pronto:</b>\n${esc(url)}`;
  }
  const lines = formatProductLines(outcome);
  if (outcome.reused) lines.push("♻️ Link já gerado recentemente para este produto; reaproveitado para evitar duplicidade.");
  lines.push(`🔗 <b>Seu link:</b>\n${esc(url)}`);
  return lines.join("\n");
}

function formatFailureBlock(result: MessageLinkResult, includeLink: boolean): string {
  const lines: string[] = [];
  if (includeLink) lines.push(`🔗 ${esc(result.link.raw)}`);
  lines.push(esc(friendlyFailure(result)));
  return lines.join("\n");
}

function hasSurroundingText(originalText: string, results: MessageLinkResult[]): boolean {
  const spans = results
    .flatMap((result) => result.link.occurrences)
    .sort((a, b) => a.start - b.start);
  let rest = "";
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    rest += originalText.slice(cursor, span.start);
    cursor = span.end;
  }
  rest += originalText.slice(cursor);
  return /[\p{L}\p{N}]/u.test(rest);
}

/** Mantém o texto original e troca cada endereço pelo link convertido quando possível. */
function replaceLinksInText(originalText: string, results: MessageLinkResult[]): string {
  const spans = results
    .flatMap((result) => {
      const outcome = convertedOutcome(result.outcome);
      return result.link.occurrences.map((occurrence) => ({
        start: occurrence.start,
        end: occurrence.end,
        replacement: outcome ? outcome.affiliateUrl! : originalText.slice(occurrence.start, occurrence.end),
      }));
    })
    .sort((a, b) => a.start - b.start);

  let out = "";
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    out += esc(originalText.slice(cursor, span.start));
    out += esc(span.replacement);
    cursor = span.end;
  }
  out += esc(originalText.slice(cursor));
  return out;
}

/**
 * Monta a resposta do bot para uma mensagem recebida.
 * - Sem links: pede um link.
 * - Com texto ao redor: preserva o texto e substitui apenas os endereços.
 * - Só links: mostra cada resultado com os dados confirmados pela loja.
 */
export function buildMessageReply(originalText: string, results: MessageLinkResult[]): MessageReply {
  if (!results.length) return { html: NO_LINK_MESSAGE, buttonUrl: null };

  const converted = results.filter(isConverted);
  const failed = results.filter((result) => !isConverted(result));
  const singleConverted = results.length === 1 && converted.length === 1 ? convertedOutcome(results[0].outcome) : null;
  const buttonUrl = singleConverted?.affiliateUrl ?? null;

  let headline: string | null = null;
  if (failed.length === 0) {
    headline = results.length === 1 ? "Prontinho! Seu link já está convertido. 🛍️" : "Prontinho! Seus links já estão convertidos. 🛍️";
  } else if (converted.length > 0) {
    headline = results.length === 1 ? "Prontinho! Seu link já está convertido. 🛍️" : "Prontinho! Converti os links que consegui. 🛍️";
  }

  if (hasSurroundingText(originalText, results)) {
    const parts: string[] = [];
    if (headline) parts.push(headline);
    parts.push(replaceLinksInText(originalText, results));
    if (failed.length) {
      parts.push(failed.map((result) => `⚠️ ${formatFailureBlock(result, true)}`).join("\n\n"));
    }
    return { html: parts.join("\n\n"), buttonUrl };
  }

  const blocks = results.map((result) => {
    const outcome = convertedOutcome(result.outcome);
    if (outcome) return formatConvertedBlock(outcome);
    const includeLink = results.length > 1;
    return formatFailureBlock(result, includeLink);
  });

  const parts: string[] = [];
  if (headline) parts.push(headline);
  if (blocks.length === 1) {
    parts.push(blocks[0]);
  } else {
    parts.push(blocks.map((block, index) => `<b>${index + 1}.</b> ${block}`).join("\n\n"));
  }
  return { html: parts.join("\n\n"), buttonUrl };
}

export function formatOutcome(outcome: ConversionOutcome): { html: string; buttonUrl: string | null; buttonText?: string } {
  const platformLabel = PLATFORM_LABELS[outcome.platform] ?? "a loja";
  const url = outcome.affiliateUrl;

  if (outcome.status === "success" && url) {
    const title = outcome.product?.title ? truncate(outcome.product.title, 140) : `Produto na ${platformLabel}`;
    const price = formatBRL(outcome.product?.price ?? null, outcome.product?.currency ?? "BRL");
    const lines: string[] = ["Prontinho! Seu link já está convertido. 🛍️", "", `📦 <b>${esc(title)}</b>`];
    if (price) lines.push(`💰 ${esc(price)}`);
    if (outcome.product?.discountPercent && outcome.product.discountPercent > 0) {
      lines.push(`🏷️ Desconto informado: ${esc(outcome.product.discountPercent)}%`);
    }
    const shopLine = [outcome.product?.shopName, platformLabel].filter(Boolean).join(" • ");
    if (shopLine) lines.push(`🛍️ ${esc(shopLine)}`);
    lines.push(`🏪 Loja: <b>${esc(platformLabel)}</b>`);
    if (outcome.reused) lines.push("♻️ Link já gerado recentemente para este produto; reaproveitado para evitar duplicidade.");
    lines.push("", "🔗 <b>Seu link:</b>", esc(url));
    return { html: lines.join("\n"), buttonUrl: url, buttonText: "🔗 Abrir link" };
  }

  if (outcome.status === "already_affiliate" && url) {
    const lines = [
      "Prontinho! Seu link já estava pronto. 🛍️",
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
  const reason =
    outcome.status === "unsupported"
      ? UNSUPPORTED_STORE_MESSAGE
      : outcome.status === "error"
        ? GENERIC_FAILURE_MESSAGE
        : outcome.message || GENERIC_FAILURE_MESSAGE;
  const lines = [`${prefix} <b>Não foi possível gerar o link</b>`, "", esc(reason)];
  if (outcome.errorCode) lines.push("", `<i>Código: ${esc(outcome.errorCode)}</i>`);
  return { html: lines.join("\n"), buttonUrl: null };
}

export function publicWelcome(isAdmin: boolean): string {
  const lines = [
    "👋 <b>Olá! Eu sou o Kupora.</b>",
    "",
    "Sou um gerador de links de grandes empresas de e-commerce.",
    "Envie o link de um produto e eu devolvo o link pronto para você.",
    "",
    "✅ Conversão automática ativa: <b>Shopee</b>",
    "🕒 Aguardando credenciais: <b>Amazon</b>",
    "ℹ️ Mercado Livre e Magalu: conversão automática indisponível nesta versão. Eu aviso quando o link não puder ser convertido.",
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
    "3. Receba o link pronto confirmado pela loja.",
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
