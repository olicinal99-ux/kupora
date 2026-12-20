import { escapeHtml as esc, formatBRL, formatDateTime, truncate } from "../format";
import { listPublicIntegrations } from "../services/integrations";
import { countUsers } from "../services/users";
import { getStats, type AdminOverview, type UserStats } from "../services/stats";
import { getAdminTelegramIds, getRuntimeSettings } from "../settings";
import { PLATFORM_LABELS } from "../integrations/catalog";
import type { ConversionOutcome } from "../types";
import type { MessageLinkResult } from "../services/message-flow";
import type { BotState, BotStatus } from "./types";

export const NO_LINK_MESSAGE = "Não encontrei nenhum link nessa mensagem. Envie um link de produto para eu converter!";
export const UNSUPPORTED_STORE_MESSAGE = "Esse marketplace ainda não está disponível no Kupora.";
export const GENERIC_FAILURE_MESSAGE = "Não consegui converter esse link agora. Tente novamente daqui a pouco.";

export interface MessageReply {
  html: string;
  buttonUrl: string | null;
}

/** Cor (emoji) de cada marketplace nas respostas e na reação à mensagem do usuário. */
const PLATFORM_COLORS: Record<string, string> = {
  shopee: "🧡",
  mercado_livre: "💛",
};

export function platformColor(platform: string | null | undefined): string {
  return (platform && PLATFORM_COLORS[platform]) || "🔗";
}

/** Emoji de reação quando todos os links convertidos são do mesmo marketplace. */
export function reactionEmojiForResults(results: MessageLinkResult[]): string | null {
  const platforms = new Set<string>();
  for (const result of results) {
    const outcome = convertedOutcome(result.outcome);
    if (outcome) platforms.add(outcome.platform);
  }
  if (platforms.size !== 1) return null;
  const [platform] = [...platforms];
  return PLATFORM_COLORS[platform] ?? null;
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
      return result.outcome.platform === "mercado_livre" && result.outcome.message
        ? result.outcome.message
        : GENERIC_FAILURE_MESSAGE;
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
  const color = platformColor(outcome.platform);
  const lines: string[] = [];
  const title = outcome.product?.title ? truncate(outcome.product.title, 140) : null;
  if (title) lines.push(`${color} 📦 <b>${esc(title)}</b>`);
  const price = formatBRL(outcome.product?.price ?? null, outcome.product?.currency ?? "BRL");
  if (price) lines.push(`${color} 💰 ${esc(price)}`);
  if (outcome.product?.discountPercent && outcome.product.discountPercent > 0) {
    lines.push(`${color} 🏷️ Desconto informado: ${esc(outcome.product.discountPercent)}%`);
  }
  const shopLine = [outcome.product?.shopName, platformLabel].filter(Boolean).join(" • ");
  if (shopLine) lines.push(`${color} ${esc(shopLine)}`);
  return lines;
}

function formatConvertedBlock(outcome: ConversionOutcome): string {
  const url = outcome.affiliateUrl!;
  const color = platformColor(outcome.platform);
  if (outcome.status === "already_affiliate") {
    return `${color} <b>Link já estava pronto:</b>\n${esc(url)}`;
  }
  const lines = formatProductLines(outcome);
  if (outcome.reused) lines.push("♻️ Link já gerado recentemente para este produto; reaproveitado para evitar duplicidade.");
  lines.push(`${color} <b>Seu link:</b>\n${esc(url)}`);
  return lines.join("\n");
}

function formatFailureBlock(result: MessageLinkResult, includeLink: boolean): string {
  const lines: string[] = [];
  if (includeLink) lines.push(`🔗 ${esc(result.link.raw)}`);
  lines.push(esc(friendlyFailure(result)));
  return lines.join("\n");
}

/**
 * Monta a resposta do bot para uma mensagem recebida.
 * - Sem links: pede um link.
 * - Com links: mostra um bloco organizado por produto, com os dados confirmados pela loja.
 *   A mensagem original não é copiada.
 */
export function buildMessageReply(_originalText: string, results: MessageLinkResult[]): MessageReply {
  if (!results.length) return { html: NO_LINK_MESSAGE, buttonUrl: null };

  const converted = results.filter(isConverted);
  const failed = results.filter((result) => !isConverted(result));
  const singleConverted = results.length === 1 && converted.length === 1 ? convertedOutcome(results[0].outcome) : null;
  const buttonUrl = singleConverted?.affiliateUrl ?? null;

  const intro = results.length > 1 ? `Encontrei ${results.length} links na sua mensagem! 💜` : null;

  let headline: string | null = null;
  if (failed.length === 0) {
    headline = results.length === 1 ? "Prontinho! Seu link já está convertido. 🛍️" : "Prontinho! Seus links já estão convertidos. 🛍️";
  } else if (converted.length > 0) {
    headline = results.length === 1 ? "Prontinho! Seu link já está convertido. 🛍️" : "Prontinho! Converti os links que consegui. 🛍️";
  }

  const blocks = results.map((result) => {
    const outcome = convertedOutcome(result.outcome);
    if (outcome) return formatConvertedBlock(outcome);
    return formatFailureBlock(result, true);
  });

  const singleColor = reactionEmojiForResults(results);
  const parts: string[] = [];
  if (intro) parts.push(intro);
  if (headline) parts.push(singleColor ? `${singleColor} ${headline}` : headline);
  if (blocks.length === 1) {
    parts.push(blocks[0]);
  } else {
    parts.push(blocks.map((block, index) => `<b>${index + 1}.</b> ${block}`).join("\n\n"));
  }
  return { html: parts.join("\n\n"), buttonUrl };
}

export function formatOutcome(outcome: ConversionOutcome): { html: string; buttonUrl: string | null; buttonText?: string } {
  const platformLabel = PLATFORM_LABELS[outcome.platform] ?? "a loja";
  const color = platformColor(outcome.platform);
  const url = outcome.affiliateUrl;

  if (outcome.status === "success" && url) {
    const title = outcome.product?.title ? truncate(outcome.product.title, 140) : `Produto na ${platformLabel}`;
    const price = formatBRL(outcome.product?.price ?? null, outcome.product?.currency ?? "BRL");
    const lines: string[] = [`${color} Prontinho! Seu link já está convertido. 🛍️`, "", `${color} 📦 <b>${esc(title)}</b>`];
    if (price) lines.push(`${color} 💰 ${esc(price)}`);
    if (outcome.product?.discountPercent && outcome.product.discountPercent > 0) {
      lines.push(`${color} 🏷️ Desconto informado: ${esc(outcome.product.discountPercent)}%`);
    }
    const shopLine = [outcome.product?.shopName, platformLabel].filter(Boolean).join(" • ");
    if (shopLine) lines.push(`${color} ${esc(shopLine)}`);
    lines.push(`${color} Loja: <b>${esc(platformLabel)}</b>`);
    if (outcome.reused) lines.push("♻️ Link já gerado recentemente para este produto; reaproveitado para evitar duplicidade.");
    lines.push("", `${color} <b>Seu link:</b>`, esc(url));
    return { html: lines.join("\n"), buttonUrl: url, buttonText: "🔗 Abrir link" };
  }

  if (outcome.status === "already_affiliate" && url) {
    const lines = [
      `${color} Prontinho! Seu link já estava pronto. 🛍️`,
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
  const ready = new Set(
    listPublicIntegrations()
      .filter((item) => item.readyForConversion)
      .map((item) => item.id),
  );
  const automatic: string[] = [];
  if (ready.has("shopee")) automatic.push("Shopee");
  if (ready.has("mercado_livre")) automatic.push("Mercado Livre");
  const waiting: string[] = [];
  if (!ready.has("amazon")) waiting.push("Amazon");
  if (!ready.has("mercado_livre")) waiting.push("Mercado Livre");
  const lines = [
    "👋 <b>Olá! Eu sou o Kupora.</b>",
    "",
    "Sou um gerador de links de grandes empresas de e-commerce.",
    "Envie o link de um produto e eu devolvo o link pronto para você.",
    "",
    `✅ Conversão automática: <b>${automatic.length ? automatic.join(" e ") : "nenhuma no momento"}</b>`,
  ];
  if (waiting.length) lines.push(`🕒 Aguardando credenciais: <b>${waiting.join(" e ")}</b>.`);
  lines.push(
    "ℹ️ Magalu: links de vitrine são reconhecidos; links comuns não são convertidos.",
    "",
    "Pode enviar link no texto, em foto, vídeo ou documento com legenda. Não precisa de cadastro nem senha.",
    "",
    "Use /ajuda para ver os comandos.",
  );
  if (isAdmin) lines.push("", "🔐 Você é administrador autorizado. Os comandos administrativos aparecem em /ajuda.");
  return lines.join("\n");
}

export function publicHelp(isAdmin: boolean): string {
  const lines = [
    "📌 <b>Como usar o Kupora</b>",
    "",
    "1. Copie o link do produto.",
    "2. Envie aqui no chat, como texto ou na legenda de uma foto, vídeo ou documento.",
    "3. Receba o link pronto confirmado pela loja.",
    "",
    "Você pode enviar vários links na mesma mensagem. Eu respondo com os dados do produto e o link pronto.",
    "",
    "<b>Comandos</b>",
    "/start — Iniciar o bot",
    "/ajuda — Esta ajuda",
    "/historico — Ver suas últimas conversões",
    "/estatisticas — Resumo das suas conversões",
    "/limparhistorico — Apagar o seu histórico",
    "/marketplaces — Plataformas disponíveis",
    "/tmp — Apagar suas mensagens com links depois de 5 min (use /tmp off para desligar)",
    "/cancelar — Cancelar uma operação em andamento",
    "/sobre — Conhecer o Kupora",
    "/suporte — Informações de suporte",
    "/id — Mostrar seu ID do Telegram",
  ];
  if (isAdmin) {
    lines.push(
      "",
      "<b>Administração</b>",
      "/admin — Menu administrativo",
      "/stats — Estatísticas gerais do bot",
      "/users — Quantidade de usuários",
      "/health — Estado das integrações",
      "/marketplace_status — Marketplaces conectados",
      "/status — Status do bot e das integrações",
      "/link &lt;url&gt; — Converter um link (teste)",
      "/config — Configurações atuais",
      "/pausar — Pausar o atendimento a usuários",
      "/retomar — Retomar o atendimento",
      "/testar — Testar integrações",
      "/avisar — Avisar todos os usuários sobre o Mercado Livre",
      "/oferta e /buscar — Reservados para a V2 (canal de ofertas)",
    );
  }
  return lines.join("\n");
}

export function userHistoryText(
  items: Array<{
    createdAt: string;
    platformLabel: string;
    statusLabel: string;
    inputUrl: string;
    affiliateUrl: string | null;
  }>,
): string {
  if (!items.length) return "🗂️ Você ainda não tem conversões no histórico.\n\nEnvie um link de produto para começar!";
  const lines = ["🗂️ <b>Suas últimas conversões</b>", ""];
  for (const item of items.slice(0, 8)) {
    lines.push(`<b>${esc(item.platformLabel)}</b> • ${esc(formatDateTime(item.createdAt))} • ${esc(item.statusLabel)}`);
    lines.push(`De: ${esc(truncate(item.inputUrl, 70))}`);
    if (item.affiliateUrl) lines.push(`Para: ${esc(truncate(item.affiliateUrl, 70))}`);
    lines.push("");
  }
  lines.push("<i>Use /limparhistorico para apagar o seu histórico.</i>");
  return lines.join("\n").trim();
}

export function userStatsText(stats: UserStats): string {
  const lines = ["📊 <b>Suas estatísticas</b>", ""];
  lines.push(`Links enviados: <b>${stats.total}</b>`);
  lines.push(`Links convertidos: <b>${stats.converted}</b>`);
  if (stats.alreadyAffiliate) lines.push(`Já estavam prontos: <b>${stats.alreadyAffiliate}</b>`);
  lines.push(`Não convertidos: <b>${stats.failed}</b>`);
  if (stats.byPlatform.length) {
    lines.push("", "<b>Marketplaces usados</b>");
    for (const item of stats.byPlatform) lines.push(`• ${esc(item.label)}: <b>${item.count}</b>`);
  } else {
    lines.push("", "Você ainda não converteu nenhum link.");
  }
  return lines.join("\n");
}

function availabilityLine(id: string, readyForConversion: boolean): string {
  switch (id) {
    case "shopee":
    case "amazon":
    case "mercado_livre":
      return readyForConversion ? "disponível" : "aguardando configuração";
    case "magalu":
      return "reconhece links de vitrine; sem conversão automática";
    default:
      return "indisponível";
  }
}

export function publicMarketplacesText(): string {
  const integrations = listPublicIntegrations().filter((item) => item.kind === "marketplace");
  const lines = ["🛒 <b>Marketplaces</b>", ""];
  for (const item of integrations) {
    const icon =
      item.id === "shopee" || item.id === "amazon" || item.id === "mercado_livre"
        ? item.readyForConversion
          ? "🟢"
          : "🕒"
        : "⚪";
    lines.push(`${icon} <b>${esc(item.name)}</b> — ${esc(availabilityLine(item.id, item.readyForConversion))}`);
  }
  lines.push("", "<i>Envie um link e eu digo se consigo converter.</i>");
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
    "O Kupora roda somente como bot. Configure as credenciais e os administradores pelas variáveis de ambiente do servidor: TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME, SHOPEE_APP_ID, SHOPEE_APP_SECRET, ML_AFFILIATE_TAG, ML_AFFILIATE_COOKIES_JSON e ADMIN_TELEGRAM_IDS.",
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

export function adminMenuText(
  status: BotStatus,
  overview: AdminOverview,
  users: { total: number; blocked: number; active7d: number },
): string {
  return [
    "🛠️ <b>Painel administrativo do Kupora</b>",
    "",
    `Bot: <b>${esc(status.username)}</b> — ${esc(stateLabel(status.state))}`,
    `Usuários: <b>${users.total}</b> • ativos (7 dias): <b>${users.active7d}</b> • bloqueados: <b>${users.blocked}</b>`,
    `Conversões: <b>${overview.total}</b> • sucesso: <b>${overview.converted}</b> • falhas: <b>${overview.failed}</b>`,
    "",
    "<b>Comandos</b>",
    "/stats — Estatísticas gerais e por marketplace",
    "/users — Usuários do bot",
    "/health — Estado das integrações",
    "/marketplace_status — Marketplaces conectados",
    "/status — Status resumido",
    "/config — Configurações atuais",
    "/link &lt;url&gt; — Testar conversão",
    "/testar — Testar integrações",
    "/pausar e /retomar — Pausar ou retomar o atendimento",
  ].join("\n");
}

export function adminStatsText(overview: AdminOverview): string {
  const lines = [
    "📈 <b>Estatísticas gerais do Kupora</b>",
    "",
    `Total de conversões: <b>${overview.total}</b>`,
    `Convertidas: <b>${overview.converted}</b> (novas: ${overview.generated}, já afiliadas: ${overview.alreadyAffiliate})`,
    `Reaproveitadas do cache: <b>${overview.reused}</b>`,
    `Com falha: <b>${overview.failed}</b>`,
    `Indisponíveis ou não suportadas: <b>${overview.unavailable}</b>`,
    "",
    "<b>Por marketplace</b>",
  ];
  if (!overview.byPlatform.length) {
    lines.push("Ainda não há conversões registradas.");
  } else {
    for (const item of overview.byPlatform) {
      lines.push(`• ${esc(item.label)}: ${item.total} (sucesso: ${item.converted}, falha: ${item.failed})`);
    }
  }
  lines.push("", "<b>Últimas atividades</b>");
  if (!overview.recent.length) {
    lines.push("Nenhuma atividade ainda.");
  } else {
    for (const item of overview.recent) {
      const title = item.productTitle ? truncate(item.productTitle, 40) : truncate(item.inputUrl, 40);
      lines.push(
        `#${item.id} • ${esc(formatDateTime(item.createdAt))} • ${esc(item.platformLabel)} • ${esc(item.statusLabel)} — ${esc(title)}`,
      );
    }
  }
  return lines.join("\n");
}

export function adminUsersText(users: { total: number; blocked: number; active7d: number }): string {
  return [
    "👥 <b>Usuários do Kupora</b>",
    "",
    `Total de usuários: <b>${users.total}</b>`,
    `Ativos nos últimos 7 dias: <b>${users.active7d}</b>`,
    `Bloqueados: <b>${users.blocked}</b>`,
  ].join("\n");
}

export function adminHealthText(status: BotStatus): string {
  const lines = ["🩺 <b>Saúde do Kupora</b>", "", `Bot: <b>${esc(status.username)}</b> — ${esc(stateLabel(status.state))}`, ""];
  for (const integration of listPublicIntegrations()) {
    lines.push(`• <b>${esc(integration.name)}</b>: ${esc(integration.statusLabel)}`);
    if (
      integration.kind === "marketplace" &&
      (integration.id === "shopee" || integration.id === "amazon" || integration.id === "mercado_livre")
    ) {
      lines.push(`  Conversão automática: ${integration.readyForConversion ? "pronta" : "aguardando configuração"}`);
    }
  }
  lines.push("", "<i>Nenhuma credencial é exibida aqui.</i>");
  return lines.join("\n");
}

export function adminMarketplaceStatusText(): string {
  const integrations = listPublicIntegrations().filter((item) => item.kind === "marketplace");
  const lines = ["🛒 <b>Marketplaces conectados</b>", ""];
  for (const item of integrations) {
    lines.push(`• <b>${esc(item.name)}</b>: ${esc(item.statusLabel)}`);
    const note = item.limitation || item.statusMessage;
    if (note) lines.push(`  <i>${esc(truncate(note, 200))}</i>`);
  }
  return lines.join("\n");
}
