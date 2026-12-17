import { escapeHtml as esc, truncate } from "../format";
import { listPublicIntegrations, testIntegration } from "../services/integrations";
import { convertLink } from "../services/converter";
import { getRuntimeSettings, isTelegramAdmin, setPaused } from "../settings";
import { countRecentRequests, upsertTelegramUser } from "../services/users";
import { getStats, listConversions } from "../services/stats";
import { extractFirstUrl } from "../urls";
import { logEvent } from "../logger";
import { sendHtml } from "./send";
import {
  adminConfigText,
  adminStatusText,
  formatOutcome,
  publicHelp,
  publicWelcome,
} from "./messages";
import type { BotStatus } from "./types";

async function handleAdminCommand(
  token: string,
  chatId: string,
  userId: string,
  command: string,
  rest: string,
  replyTo: number,
  getStatus: () => BotStatus,
): Promise<void> {
  switch (command) {
    case "status":
      await sendHtml(token, chatId, adminStatusText(getStatus()), { replyTo });
      return;
    case "link": {
      const url = extractFirstUrl(rest);
      if (!url) {
        await sendHtml(token, chatId, "Use assim: <code>/link https://shopee.com.br/product/...</code>", { replyTo });
        return;
      }
      const outcome = await convertLink(url, { source: "telegram", telegramUserId: userId, chatId });
      const formatted = formatOutcome(outcome);
      await sendHtml(token, chatId, formatted.html, { replyTo, buttonUrl: formatted.buttonUrl, buttonText: formatted.buttonText });
      return;
    }
    case "marketplaces": {
      const integrations = listPublicIntegrations().filter((item) => item.kind === "marketplace");
      const lines = ["🛒 <b>Marketplaces</b>", ""];
      for (const item of integrations) {
        lines.push(`<b>${esc(item.name)}</b> — ${esc(item.statusLabel)}`);
        const detail = item.limitation || item.statusMessage;
        if (detail) lines.push(`<i>${esc(truncate(detail, 260))}</i>`);
        lines.push("");
      }
      await sendHtml(token, chatId, lines.join("\n").trim(), { replyTo });
      return;
    }
    case "config":
      await sendHtml(token, chatId, adminConfigText(), { replyTo });
      return;
    case "pausar": {
      if (getRuntimeSettings().paused) {
        await sendHtml(token, chatId, "⏸️ O Kupora já está pausado.", { replyTo });
        return;
      }
      setPaused(true);
      logEvent("info", "admin", "Atendimento pausado pelo Telegram", { by: userId });
      await sendHtml(token, chatId, "⏸️ <b>Atendimento pausado.</b>\n\nNovos links de usuários não serão processados até você usar /retomar. Você ainda pode usar /link para testar.", { replyTo });
      return;
    }
    case "retomar": {
      if (!getRuntimeSettings().paused) {
        await sendHtml(token, chatId, "▶️ O Kupora já está ativo.", { replyTo });
        return;
      }
      setPaused(false);
      logEvent("info", "admin", "Atendimento retomado pelo Telegram", { by: userId });
      await sendHtml(token, chatId, "▶️ <b>Atendimento retomado.</b>\n\nO Kupora voltou a processar links.", { replyTo });
      return;
    }
    case "historico": {
      const history = listConversions({ limit: 5 });
      if (!history.items.length) {
        await sendHtml(token, chatId, "🗂️ Ainda não há conversões registradas.", { replyTo });
        return;
      }
      const lines = ["🗂️ <b>Últimas conversões</b>", ""];
      for (const item of history.items) {
        const when = new Date(item.createdAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
        const title = item.productTitle ? truncate(item.productTitle, 46) : truncate(item.inputUrl, 46);
        lines.push(`<b>#${item.id}</b> • ${when} • ${esc(item.platformLabel)} • ${esc(item.statusLabel)}`);
        lines.push(esc(title));
        if (item.affiliateUrl) lines.push(esc(item.affiliateUrl));
        lines.push("");
      }
      lines.push("<i>Este é um resumo das últimas conversões registradas no servidor.</i>");
      await sendHtml(token, chatId, lines.join("\n"), { replyTo });
      return;
    }
    case "estatisticas": {
      const week = getStats(7);
      const month = getStats(30);
      const lines = ["📈 <b>Estatísticas do Kupora</b>", ""];
      for (const [label, stats] of [["Últimos 7 dias", week], ["Últimos 30 dias", month]] as const) {
        lines.push(`<b>${label}</b>`);
        lines.push(`Pedidos: ${stats.totals.requests} • Links novos: ${stats.totals.uniqueSuccess} • Reaproveitados: ${stats.totals.reused}`);
        lines.push(`Já afiliados: ${stats.totals.alreadyAffiliate} • Falhas: ${stats.totals.failed} • Indisponíveis: ${stats.totals.unavailable}`);
        lines.push(`Taxa de sucesso: ${stats.totals.successRate === null ? "—" : `${stats.totals.successRate}%`}`);
        if (stats.platforms.length) {
          lines.push(stats.platforms.map((p) => `${esc(p.label)}: ${p.requests} pedido(s), ${p.uniqueSuccess} novo(s)`).join(" • "));
        }
        lines.push("");
      }
      lines.push("<i>Cliques e vendas não são coletados nesta versão. Não confunda cliques com vendas.</i>");
      await sendHtml(token, chatId, lines.join("\n"), { replyTo });
      return;
    }
    case "testar": {
      const ids = ["shopee", "amazon", "mercado_livre", "magalu", "telegram"] as const;
      const lines = ["🔎 <b>Teste de integrações</b>", ""];
      for (const id of ids) {
        const result = await testIntegration(id);
        lines.push(`<b>${esc(result.name)}</b>: ${esc(result.statusLabel)}`);
        const detail = result.status === "error" ? result.lastError || result.statusMessage : result.statusMessage || result.limitation;
        if (detail) lines.push(`<i>${esc(truncate(detail, 260))}</i>`);
        lines.push("");
      }
      await sendHtml(token, chatId, lines.join("\n").trim(), { replyTo });
      return;
    }
    case "oferta":
    case "buscar":
      await sendHtml(
        token,
        chatId,
        "🧩 <b>Recurso da V2</b>\n\nBusca automática e publicação de ofertas em canal não fazem parte desta primeira versão. Nada foi publicado. Nesta versão o Kupora converte os links enviados pelos usuários.",
        { replyTo },
      );
      return;
    default:
      await sendHtml(token, chatId, "Comando administrativo não reconhecido. Use /help.", { replyTo });
  }
}

const ADMIN_COMMANDS = new Set([
  "status",
  "oferta",
  "link",
  "buscar",
  "marketplaces",
  "config",
  "pausar",
  "retomar",
  "historico",
  "estatisticas",
  "testar",
]);

export async function handleUpdate(update: any, token: string, getStatus: () => BotStatus): Promise<void> {
  const message = update?.message;
  if (!message || !message.chat || !message.from || message.from.is_bot) return;
  const chatId = String(message.chat.id);
  const userId = String(message.from.id);
  const replyTo = typeof message.message_id === "number" ? message.message_id : undefined;
  const text = typeof message.text === "string" ? message.text.trim() : "";
  const user = upsertTelegramUser(message.from);
  if (!text) return;

  const isAdmin = isTelegramAdmin(userId);

  if (user.blocked && !isAdmin) {
    await sendHtml(token, chatId, "⛔ Seu acesso ao Kupora está bloqueado. Fale com o administrador.", { replyTo });
    return;
  }

  let command: string | null = null;
  let rest = "";
  if (text.startsWith("/")) {
    const firstLine = text.split(/\s+/)[0];
    command = firstLine.split("@")[0].toLowerCase();
    rest = text.slice(firstLine.length).trim();
  }

  if (command) {
    switch (command) {
      case "/start":
        await sendHtml(token, chatId, publicWelcome(isAdmin), { replyTo });
        return;
      case "/help":
        await sendHtml(token, chatId, publicHelp(isAdmin), { replyTo });
        return;
      case "/sobre":
        await sendHtml(
          token,
          chatId,
          "🤖 <b>Sobre o Kupora</b>\n\nO Kupora é um bot que transforma links de produtos em links de afiliado confirmados pela API da loja.\n\nNesta primeira versão, o foco é a conversão individual de links. Busca automática, canal de ofertas e publicação de promoções ficam para a V2.\n\n<i>Links de afiliado podem gerar comissão ao administrador do bot.</i>",
          { replyTo },
        );
        return;
      case "/suporte":
        await sendHtml(
          token,
          chatId,
          "🛟 <b>Suporte</b>\n\nFale com o administrador do Kupora.\n\nSe um link não funcionar, envie o link e diga o horário da tentativa. Assim o administrador consegue verificar o registro no servidor.",
          { replyTo },
        );
        return;
      case "/id":
        await sendHtml(
          token,
          chatId,
          `🪪 Seu ID de usuário: <code>${esc(userId)}</code>\nID deste chat: <code>${esc(chatId)}</code>\n\nO administrador pode usar o ID de usuário para autorizar comandos administrativos.`,
          { replyTo },
        );
        return;
      default:
        break;
    }

    if (ADMIN_COMMANDS.has(command.slice(1))) {
      if (!isAdmin) {
        await sendHtml(token, chatId, "⛔ Este comando é restrito a administradores autorizados.", { replyTo });
        return;
      }
      await handleAdminCommand(token, chatId, userId, command.slice(1), rest, replyTo ?? 0, getStatus);
      return;
    }
    await sendHtml(token, chatId, "Comando não reconhecido. Use /help para ver os comandos disponíveis.", { replyTo });
    return;
  }

  const url = extractFirstUrl(text);
  if (!url) {
    await sendHtml(
      token,
      chatId,
      "Envie um link de produto para eu converter. Por exemplo:\n<code>https://shopee.com.br/product/...</code>\n\nUse /help para ver os comandos.",
      { replyTo },
    );
    return;
  }

  const settings = getRuntimeSettings();
  if (settings.paused && !isAdmin) {
    await sendHtml(token, chatId, "⏸️ O Kupora está temporariamente pausado pelo administrador. Tente novamente mais tarde.", { replyTo });
    return;
  }

  if (!isAdmin) {
    const since = new Date(Date.now() - 3600_000).toISOString();
    if (countRecentRequests(userId, since) >= settings.rateLimitPerHour) {
      await sendHtml(
        token,
        chatId,
        `⏳ Você atingiu o limite de ${settings.rateLimitPerHour} links por hora. Tente novamente mais tarde.`,
        { replyTo },
      );
      return;
    }
  }

  const outcome = await convertLink(url, { source: "telegram", telegramUserId: userId, chatId });
  const formatted = formatOutcome(outcome);
  await sendHtml(token, chatId, formatted.html, { replyTo, buttonUrl: formatted.buttonUrl, buttonText: formatted.buttonText });
}
