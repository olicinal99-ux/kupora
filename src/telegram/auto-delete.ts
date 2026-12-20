import { logEvent, redact } from "../logger";
import { deleteMessage } from "./send";

const pending = new Set<ReturnType<typeof setTimeout>>();

/** Agenda a exclusão da mensagem do usuário, mantendo a resposta do bot no chat. */
export function scheduleMessageDelete(
  token: string,
  chatId: string,
  messageId: number,
  minutes: number,
  send: (token: string, chatId: string, messageId: number) => Promise<void> = deleteMessage,
): void {
  const timer = setTimeout(() => {
    pending.delete(timer);
    send(token, chatId, messageId).catch((error) => {
      logEvent("warn", "telegram", "Falha ao apagar mensagem agendada", {
        error: redact(error instanceof Error ? error.message : String(error)),
      });
    });
  }, minutes * 60_000);
  (timer as { unref?: () => void }).unref?.();
  pending.add(timer);
}

export function cancelScheduledDeletes(): void {
  for (const timer of pending) clearTimeout(timer);
  pending.clear();
}
