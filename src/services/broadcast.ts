import { sleep } from "../http";
import { logEvent, redact } from "../logger";
import { telegramApi } from "../telegram/api";
import { getIntegrationSecret } from "./integrations";
import { listBroadcastRecipients } from "./users";

export const ML_WORKING_ANNOUNCEMENT =
  "🤖 <b>Novidade no Kupora!</b>\n\n" +
  "A conversão de links do <b>Mercado Livre</b> voltou a funcionar. 🎉\n\n" +
  "Envie um link comum do Mercado Livre ou um link curto <code>meli.la</code> e eu devolvo o link pronto.\n\n" +
  "Os outros marketplaces continuam funcionando normalmente. Use /ajuda para ver os comandos.";

export interface BroadcastResult {
  total: number;
  sent: number;
  failed: number;
}

/** Envia o aviso para todos os usuários não bloqueados registrados no bot. */
export async function broadcastToUsers(html: string): Promise<BroadcastResult> {
  const token = getIntegrationSecret("telegram", "botToken");
  if (!token) {
    throw new Error("Token do Telegram não configurado");
  }
  const recipients = listBroadcastRecipients();
  let sent = 0;
  let failed = 0;
  for (const chatId of recipients) {
    const response = await telegramApi(
      token,
      "sendMessage",
      { chat_id: chatId, text: html.slice(0, 4096), parse_mode: "HTML", disable_web_page_preview: true },
      15_000,
    );
    if (response.ok) {
      sent += 1;
    } else {
      failed += 1;
      logEvent("warn", "broadcast", "Falha ao enviar aviso a um usuário", {
        code: response.error_code,
        error: redact(response.description ?? ""),
      });
    }
    await sleep(60);
  }
  logEvent("info", "broadcast", "Aviso enviado aos usuários", { total: recipients.length, sent, failed });
  return { total: recipients.length, sent, failed };
}
