import { escapeHtml as esc, truncate } from "../format";
import { listPublicIntegrations, testIntegration } from "../services/integrations";
import { convertLink } from "../services/converter";
import { ML_WORKING_ANNOUNCEMENT, broadcastToUsers } from "../services/broadcast";
import { groupMessageLinks, processMessageLinks } from "../services/message-flow";
import {
  getAutoDeleteMinutes,
  getRuntimeSettings,
  isTelegramAdmin,
  setAutoDeleteMinutes,
  setPaused,
} from "../settings";
import { countActiveUsers, countRecentRequests, countUsers, upsertTelegramUser } from "../services/users";
import {
  clearUserHistory,
  getAdminOverview,
  getStats,
  getUserStats,
  listConversions,
  listUserConversions,
} from "../services/stats";
import { extractFirstUrl } from "../urls";
import { logEvent } from "../logger";
import { reactToMessage, sendHtml } from "./send";
import { scheduleMessageDelete } from "./auto-delete";
import { buildMessageText } from "./message-content";
import {
  NO_LINK_MESSAGE,
  adminConfigText,
  adminHealthText,
  adminMarketplaceStatusText,
  adminMenuText,
  adminStatsText,
  adminStatusText,
  adminUsersText,
  buildMessageReply,
  formatOutcome,
  publicHelp,
  publicMarketplacesText,
  publicWelcome,
  reactionEmojiForResults,
  userHistoryText,
  userStatsText,
} from "./messages";
import type { BotStatus } from "./types";

const MAX_LINKS_PER_MESSAGE = 15;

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
    case "admin": {
      const overview = getAdminOverview();
      const users = countUsers();
      const active7d = countActiveUsers(new Date(Date.now() - 7 * 86_400_000).toISOString());
      await sendHtml(token, chatId, adminMenuText(getStatus(), overview, { ...users, active7d }), { replyTo });
      return;
    }
    case "stats":
      await sendHtml(token, chatId, adminStatsText(getAdminOverview()), { replyTo });
      return;
    case "users": {
      const users = countUsers();
      const active7d = countActiveUsers(new Date(Date.now() - 7 * 86_400_000).toISOString());
      await sendHtml(token, chatId, adminUsersText({ ...users, active7d }), { replyTo });
      return;
    }
    case "health":
      await sendHtml(token, chatId, adminHealthText(getStatus()), { replyTo });
      return;
    case "marketplace_status":
      await sendHtml(token, chatId, adminMarketplaceStatusText(), { replyTo });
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
    case "avisar": {
      try {
        const result = await broadcastToUsers(ML_WORKING_ANNOUNCEMENT);
        const extra = result.failed ? ` Falhas: ${result.failed}.` : "";
        await sendHtml(token, chatId, `📣 Aviso enviado para ${result.sent} de ${result.total} usuário(s).${extra}`, { replyTo });
      } catch {
        await sendHtml(token, chatId, "Não foi possível enviar o aviso agora. Confira o token do Telegram.", { replyTo });
      }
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
      await sendHtml(token, chatId, "Comando administrativo não reconhecido. Use /ajuda.", { replyTo });
  }
}

const ADMIN_COMMANDS = new Set([
  "status",
  "oferta",
  "link",
  "buscar",
  "config",
  "pausar",
  "retomar",
  "testar",
  "avisar",
  "admin",
  "stats",
  "users",
  "health",
  "marketplace_status",
]);

export async function handleUpdate(update: any, token: string, getStatus: () => BotStatus): Promise<void> {
  const message = update?.message;
  if (!message || !message.chat || !message.from || message.from.is_bot) return;
  const chatId = String(message.chat.id);
  const userId = String(message.from.id);
  const replyTo = typeof message.message_id === "number" ? message.message_id : undefined;
  const rawText = typeof message.text === "string" ? message.text.trim() : "";
  const content = buildMessageText(message);
  const text = content.text;
  const user = upsertTelegramUser(message.from);
  if (!text) return;

  const isAdmin = isTelegramAdmin(userId);

  if (user.blocked && !isAdmin) {
    await sendHtml(token, chatId, "⛔ Seu acesso ao Kupora está bloqueado. Fale com o administrador.", { replyTo });
    return;
  }

  let command: string | null = null;
  let rest = "";
  if (rawText.startsWith("/")) {
    const firstLine = rawText.split(/\s+/)[0];
    command = firstLine.split("@")[0].toLowerCase();
    rest = rawText.slice(firstLine.length).trim();
  }

  if (command) {
    switch (command) {
      case "/start":
        await sendHtml(token, chatId, publicWelcome(isAdmin), { replyTo });
        return;
      case "/help":
      case "/ajuda":
        await sendHtml(token, chatId, publicHelp(isAdmin), { replyTo });
        return;
      case "/sobre":
        await sendHtml(
          token,
          chatId,
          "🤖 <b>Sobre o Kupora</b>\n\nO Kupora é um gerador de links de grandes empresas de e-commerce. Envie o link de um produto e ele devolve o link pronto.\n\nBusca automática, canal de ofertas e publicação de promoções ficam para a V2.",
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
      case "/cancelar":
        await sendHtml(token, chatId, "Não há nenhuma operação em andamento para cancelar. Envie um link quando quiser converter.", { replyTo });
        return;
      case "/historico":
        await sendHtml(token, chatId, userHistoryText(listUserConversions(userId, 8)), { replyTo });
        return;
      case "/estatisticas":
        await sendHtml(token, chatId, userStatsText(getUserStats(userId)), { replyTo });
        return;
      case "/limparhistorico": {
        if (rest.toLowerCase() === "confirmar") {
          const removed = clearUserHistory(userId);
          await sendHtml(token, chatId, `🗑️ Seu histórico foi apagado (${removed} registro(s) removido(s)).`, { replyTo });
          return;
        }
        await sendHtml(
          token,
          chatId,
          "🗑️ Isso vai apagar todo o seu histórico de conversões.\n\nPara confirmar, envie <code>/limparhistorico confirmar</code>.",
          { replyTo },
        );
        return;
      }
      case "/marketplaces":
        await sendHtml(token, chatId, publicMarketplacesText(), { replyTo });
        return;
      case "/tmp":
      case "/temporario": {
        const arg = rest.trim().toLowerCase();
        const current = getAutoDeleteMinutes(userId);
        if (arg === "off" || arg === "desligar" || arg === "0") {
          setAutoDeleteMinutes(userId, null);
          await sendHtml(
            token,
            chatId,
            "🧹 Limpeza automática desligada. Suas mensagens com links não serão mais apagadas.",
            { replyTo },
          );
          return;
        }
        if (!arg && current !== null) {
          setAutoDeleteMinutes(userId, null);
          await sendHtml(
            token,
            chatId,
            `🧹 Limpeza automática desligada (estava em ${current} min). Use /tmp para ativar de novo.`,
            { replyTo },
          );
          return;
        }
        const parsed = arg ? Number(arg.replace(",", ".")) : 5;
        if (!Number.isFinite(parsed) || parsed <= 0) {
          await sendHtml(token, chatId, "Use assim: /tmp (5 min), /tmp 10 (minutos) ou /tmp off.", { replyTo });
          return;
        }
        setAutoDeleteMinutes(userId, parsed);
        const minutes = getAutoDeleteMinutes(userId) ?? 5;
        await sendHtml(
          token,
          chatId,
          `🧹 <b>Limpeza automática ativada.</b>\n\nSua mensagem com links será apagada após ${minutes} min. A resposta do bot com o link fica no chat.\n\nUse /tmp off para desligar.`,
          { replyTo },
        );
        return;
      }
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
    await sendHtml(token, chatId, "Comando não reconhecido. Use /ajuda para ver os comandos disponíveis.", { replyTo });
    return;
  }

  const links = groupMessageLinks(text);
  if (links.length === 0) {
    await sendHtml(token, chatId, NO_LINK_MESSAGE, { replyTo });
    return;
  }
  if (links.length > MAX_LINKS_PER_MESSAGE) {
    await sendHtml(
      token,
      chatId,
      `⚠️ Encontrei ${links.length} links nesta mensagem. Envie até ${MAX_LINKS_PER_MESSAGE} links por vez.`,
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

  const results = await processMessageLinks(text, { source: "telegram", telegramUserId: userId, chatId });
  const reply = buildMessageReply(text, results);
  await sendHtml(token, chatId, reply.html, { replyTo, buttonUrl: reply.buttonUrl, buttonText: "🔗 Abrir link" });

  const reaction = reactionEmojiForResults(results);
  if (replyTo && reaction) {
    await reactToMessage(token, chatId, replyTo, reaction);
  }
  const autoDeleteMinutes = getAutoDeleteMinutes(userId);
  if (replyTo && autoDeleteMinutes) {
    scheduleMessageDelete(token, chatId, replyTo, autoDeleteMinutes);
  }
}
