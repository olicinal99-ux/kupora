import { getSetting, setSetting } from "../settings";
import { getIntegrationSecret, getIntegrationValues, isIntegrationEnabled } from "../services/integrations";
import { logEvent, redact } from "../logger";
import { sleep } from "../http";
import { telegramApi } from "./api";
import { handleUpdate } from "./handlers";
import type { BotState, BotStatus } from "./types";

export type { BotState, BotStatus } from "./types";

let state: BotState = "stopped";
let botUsername = (process.env.TELEGRAM_BOT_USERNAME ?? "kupora_bot").replace(/^@/, "");
let lastPollAt: string | null = null;
let lastError: string | null = null;
let startedAt: string | null = null;
let generation = 0;
let loopPromise: Promise<void> | null = null;
let abortController: AbortController | null = null;

export function getBotStatus(): BotStatus {
  return { state, username: botUsername, lastPollAt, lastError, startedAt, mcpVerified: true };
}

async function stopInternal(): Promise<void> {
  generation += 1;
  abortController?.abort();
  abortController = null;
  const pending = loopPromise;
  loopPromise = null;
  if (pending) {
    try {
      await pending;
    } catch {
      // ignora
    }
  }
}

export async function stopTelegramBot(): Promise<void> {
  await stopInternal();
  if (state === "running") state = "stopped";
}

/** Lê o token do cofre, valida com getMe e inicia o polling contínuo via Bot API. */
export async function startTelegramBot(): Promise<void> {
  const values = getIntegrationValues("telegram");
  botUsername = (values.botUsername || "kupora_bot").replace(/^@/, "");
  const token = getIntegrationSecret("telegram", "botToken");

  if (!isIntegrationEnabled("telegram")) {
    await stopInternal();
    state = "disabled";
    lastError = null;
    return;
  }
  if (!token) {
    await stopInternal();
    state = "not_configured";
    lastError = null;
    return;
  }

  await stopInternal();
  state = "running";
  lastError = null;
  startedAt = new Date().toISOString();
  const myGeneration = generation;

  try {
    const me = await telegramApi(token, "getMe", {}, 12_000);
    if (myGeneration !== generation) return;
    if (!me.ok || !me.result?.id) {
      state = "error";
      lastError = redact(me.description ?? "Token do bot recusado pelo Telegram.");
      logEvent("error", "telegram", `Não foi possível iniciar o bot: ${lastError}`);
      return;
    }
    if (me.result.username) botUsername = String(me.result.username);
  } catch (error) {
    if (myGeneration !== generation) return;
    state = "error";
    lastError = redact(error instanceof Error ? error.message : String(error));
    logEvent("error", "telegram", `Falha ao validar o token do bot: ${lastError}`);
    return;
  }

  const controller = new AbortController();
  abortController = controller;
  loopPromise = pollLoop(token, myGeneration, controller.signal).catch((error) => {
    if (myGeneration === generation) {
      state = "error";
      lastError = redact(error instanceof Error ? error.message : String(error));
      logEvent("error", "telegram", "Loop de polling encerrado com erro", { error: lastError });
    }
  });
  logEvent("info", "telegram", `Bot @${botUsername} iniciado via Bot API (polling contínuo).`);
}

async function pollLoop(token: string, myGeneration: number, signal: AbortSignal): Promise<void> {
  let failures = 0;
  while (myGeneration === generation && !signal.aborted) {
    try {
      let offset = Number(getSetting("telegram_offset") ?? "0") || 0;
      const response = await telegramApi(
        token,
        "getUpdates",
        { offset: offset > 0 ? offset : undefined, timeout: 25, allowed_updates: ["message"] },
        35_000,
        signal,
      );
      if (myGeneration !== generation || signal.aborted) break;
      lastPollAt = new Date().toISOString();

      if (!response.ok) {
        lastError = redact(response.description ?? `HTTP ${response.error_code ?? "?"}`);
        if (response.error_code === 401) {
          state = "error";
          logEvent("error", "telegram", "Token do bot recusado pelo Telegram (401). Polling interrompido.");
          break;
        }
        if (response.error_code === 409) {
          logEvent("error", "telegram", "Conflito de polling (409): outro processo ou webhook está usando o bot.");
          await sleep(10_000);
          continue;
        }
        if (response.error_code === 429) {
          await sleep((response.parameters?.retry_after ?? 3) * 1000);
          continue;
        }
        logEvent("warn", "telegram", `getUpdates falhou: ${lastError}`);
        await sleep(Math.min(30_000, 2000 * 2 ** Math.min(failures++, 4)));
        continue;
      }

      failures = 0;
      lastError = null;
      if (state !== "running") state = "running";
      const updates = Array.isArray(response.result) ? response.result : [];
      for (const update of updates) {
        if (myGeneration !== generation || signal.aborted) break;
        try {
          await handleUpdate(update, token, getBotStatus);
        } catch (error) {
          logEvent("error", "telegram", "Erro ao processar atualização do Telegram", {
            error: redact(error instanceof Error ? error.message : String(error)),
          });
        }
        if (typeof update.update_id === "number") {
          offset = Math.max(offset, update.update_id + 1);
          setSetting("telegram_offset", String(offset));
        }
      }
    } catch (error) {
      if (myGeneration !== generation || signal.aborted) break;
      lastError = redact(error instanceof Error ? error.message : String(error));
      logEvent("warn", "telegram", "Falha temporária no polling; nova tentativa em instantes.", { error: lastError });
      await sleep(Math.min(30_000, 2000 * 2 ** Math.min(failures++, 4)));
    }
  }
  if (myGeneration === generation) {
    if (state === "running") state = "stopped";
    loopPromise = null;
  }
}
