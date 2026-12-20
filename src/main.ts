import { resolve } from "node:path";
import { botHost, botPort, dataDir } from "./config";
import { closeDb, getDb, initDb } from "./db";
import { logEvent, redact } from "./logger";
import { ensureIntegrationsSeeded, syncIntegrationsFromEnv } from "./services/integrations";
import { getBotStatus, startTelegramBot, stopTelegramBot } from "./telegram/bot";
import { startMercadoLivreTokenRefresh } from "./services/mercado-livre-oauth";
import { checkAdminAuthorization, handleMercadoLivreOAuthRequest } from "./services/mercado-livre-oauth-routes";
import { ML_WORKING_ANNOUNCEMENT, broadcastToUsers } from "./services/broadcast";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function botPublicStatus() {
  const status = getBotStatus();
  return {
    state: status.state,
    username: status.username,
    startedAt: status.startedAt,
    lastPollAt: status.lastPollAt,
  };
}

function healthResponse(): Response {
  try {
    getDb().query("SELECT 1 AS ok").get();
  } catch {
    return json({ ok: false, app: "kupora", mode: "telegram-bot", error: "database_unavailable" }, 503);
  }
  return json({
    ok: true,
    app: "kupora",
    mode: "telegram-bot",
    time: new Date().toISOString(),
    bot: botPublicStatus(),
  });
}

function publicHealthResponse(): Response {
  try {
    getDb().query("SELECT 1 AS ok").get();
  } catch {
    return json({ ok: false, app: "kupora", status: "unhealthy" }, 503);
  }
  return json({ ok: true, app: "kupora", status: "healthy", time: new Date().toISOString() });
}

/**
 * Entrada do Kupora em modo somente-bot (Render).
 * Sobe apenas um servidor HTTP mínimo de health check, rotas OAuth do Mercado Livre e o worker do Telegram.
 */
export async function startBotService(options: { port?: number; hostname?: string } = {}) {
  initDb(resolve(dataDir(), "kupora.sqlite"));
  ensureIntegrationsSeeded();
  syncIntegrationsFromEnv();
  const stopMercadoLivreRefresh = startMercadoLivreTokenRefresh();

  const port = options.port ?? botPort();
  const hostname = options.hostname ?? botHost();

  const server = Bun.serve({
    hostname,
    port,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/health") {
        return publicHealthResponse();
      }
      if (request.method === "GET" && (url.pathname === "/healthz" || url.pathname === "/")) {
        return healthResponse();
      }
      if (request.method === "POST" && url.pathname === "/admin/avisar") {
        const denied = checkAdminAuthorization(request, url);
        if (denied) return denied;
        try {
          const result = await broadcastToUsers(ML_WORKING_ANNOUNCEMENT);
          return json({ ok: true, ...result });
        } catch {
          return json({ ok: false, error: "telegram_not_configured" }, 503);
        }
      }
      const oauthResponse = await handleMercadoLivreOAuthRequest(request, url);
      if (oauthResponse) return oauthResponse;
      return json({ ok: false, error: "Not found" }, 404);
    },
    error(error) {
      logEvent("error", "server", "Erro no servidor de health check", {
        error: redact(error instanceof Error ? error.message : String(error)),
      });
      return json({ ok: false, error: "Internal server error" }, 500);
    },
  });

  logEvent("info", "server", `Kupora (modo bot) ouvindo em http://${hostname}:${server.port} — health check em /healthz`);

  let shuttingDown = false;
  let retryDelayMs = 15_000;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let restartInFlight = false;

  const scheduleRetry = () => {
    if (shuttingDown || retryTimer) return;
    if (getBotStatus().state !== "error") return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void ensureBotRunning();
    }, retryDelayMs);
  };

  const ensureBotRunning = async () => {
    if (shuttingDown || restartInFlight) return;
    if (getBotStatus().state !== "error") return;
    restartInFlight = true;
    try {
      await startTelegramBot();
    } catch (error) {
      logEvent("error", "telegram", "Falha ao reiniciar o bot do Telegram", {
        error: redact(error instanceof Error ? error.message : String(error)),
      });
    } finally {
      restartInFlight = false;
    }
    const next = getBotStatus();
    if (next.state === "running") {
      retryDelayMs = 15_000;
      return;
    }
    if (next.state === "error") {
      retryDelayMs = Math.min(retryDelayMs * 2, 5 * 60_000);
      scheduleRetry();
    }
  };

  const startBot = async () => {
    try {
      await startTelegramBot();
    } catch (error) {
      logEvent("error", "telegram", "Falha ao iniciar o bot do Telegram", {
        error: redact(error instanceof Error ? error.message : String(error)),
      });
    }
    const status = getBotStatus();
    if (status.state === "not_configured") {
      logEvent("warn", "telegram", "Token do Telegram não configurado. Defina TELEGRAM_BOT_TOKEN nas variáveis de ambiente para ativar o bot.");
    } else if (status.state === "error") {
      scheduleRetry();
    }
  };

  void startBot();

  // Se o polling cair depois de iniciar (erro de rede, token revogado etc.), tenta reiniciar com backoff.
  const monitor = setInterval(() => {
    if (shuttingDown || restartInFlight || retryTimer) return;
    if (getBotStatus().state === "error") void ensureBotRunning();
  }, 30_000);

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(monitor);
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    logEvent("info", "server", `Encerrando Kupora (${signal})`);
    try {
      stopMercadoLivreRefresh();
    } catch {
      // ignora
    }
    try {
      await stopTelegramBot();
    } catch {
      // ignora
    }
    try {
      server.stop(true);
    } catch {
      // ignora
    }
    try {
      closeDb();
    } catch {
      // ignora
    }
    process.exit(0);
  };

  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));

  return server;
}

if (import.meta.main) {
  startBotService().catch((error) => {
    console.error("Falha ao iniciar o Kupora (modo bot):", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
