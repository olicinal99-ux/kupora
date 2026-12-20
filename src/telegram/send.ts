import { telegramApi } from "./api";
import { stripHtml } from "../format";
import { logEvent, redact } from "../logger";

export async function sendHtml(
  token: string,
  chatId: string,
  html: string,
  options: { replyTo?: number; buttonUrl?: string | null; buttonText?: string } = {},
): Promise<void> {
  const payload: Record<string, any> = {
    chat_id: chatId,
    text: html.slice(0, 4096),
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
  if (options.replyTo) payload.reply_to_message_id = options.replyTo;
  if (options.buttonUrl) {
    payload.reply_markup = {
      inline_keyboard: [[{ text: options.buttonText ?? "🔗 Abrir link", url: options.buttonUrl }]],
    };
  }
  let response = await telegramApi(token, "sendMessage", payload, 15_000);
  if (!response.ok && response.error_code === 400 && /parse|entit/i.test(response.description ?? "")) {
    delete payload.parse_mode;
    payload.text = stripHtml(html).slice(0, 4096);
    response = await telegramApi(token, "sendMessage", payload, 15_000);
  }
  if (!response.ok) {
    logEvent("warn", "telegram", "Falha ao enviar mensagem ao usuário", {
      code: response.error_code,
      error: redact(response.description ?? ""),
    });
  }
}

/** Reage à mensagem do usuário com um emoji (ex.: 🧡 Shopee, 💛 Mercado Livre). */
export async function reactToMessage(token: string, chatId: string, messageId: number, emoji: string): Promise<void> {
  const response = await telegramApi(
    token,
    "setMessageReaction",
    { chat_id: chatId, message_id: messageId, reaction: [{ type: "emoji", emoji }] },
    10_000,
  );
  if (!response.ok) {
    logEvent("warn", "telegram", "Falha ao reagir à mensagem", {
      code: response.error_code,
      error: redact(response.description ?? ""),
    });
  }
}

/** Apaga uma mensagem do chat. Só funciona onde o bot tem permissão para apagar. */
export async function deleteMessage(token: string, chatId: string, messageId: number): Promise<void> {
  const response = await telegramApi(token, "deleteMessage", { chat_id: chatId, message_id: messageId }, 10_000);
  if (!response.ok) {
    logEvent("warn", "telegram", "Falha ao apagar mensagem", {
      code: response.error_code,
      error: redact(response.description ?? ""),
    });
  }
}
