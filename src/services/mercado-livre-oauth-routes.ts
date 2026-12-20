import { createHash, timingSafeEqual } from "node:crypto";
import { logEvent } from "../logger";
import {
  buildMercadoLivreAuthorizationUrl,
  completeMercadoLivreOAuth,
  getMercadoLivreOAuthConfig,
  getMercadoLivreOAuthStatus,
  MercadoLivreOAuthError,
  safeOAuthText,
} from "./mercado-livre-oauth";

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

function htmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function htmlResponse(title: string, message: string, status: number): Response {
  const body = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlEscape(title)}</title></head><body style="font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 16px;line-height:1.5"><h1>${htmlEscape(title)}</h1><p>${htmlEscape(message)}</p></body></html>`;
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function safeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

export function checkAdminAuthorization(request: Request, url: URL): Response | null {
  const expected = env("KUPORA_ADMIN_TOKEN");
  if (!expected) {
    return jsonResponse({ ok: false, error: "admin_token_not_configured" }, 503);
  }
  const headerToken = request.headers.get("x-admin-token")?.trim() ?? "";
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  const bearerToken = authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
  const queryToken = (url.searchParams.get("token") ?? "").trim();
  const provided = headerToken || bearerToken || queryToken;
  if (!provided || !safeEqual(provided, expected)) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  }
  return null;
}

function handleStart(request: Request, url: URL): Response {
  const denied = checkAdminAuthorization(request, url);
  if (denied) return denied;
  const config = getMercadoLivreOAuthConfig();
  const missing: string[] = [];
  if (!config.clientId) missing.push("ML_CLIENT_ID");
  if (!config.clientSecret) missing.push("ML_CLIENT_SECRET");
  if (!config.redirectUri) missing.push("ML_REDIRECT_URI");
  if (missing.length > 0) {
    return jsonResponse({ ok: false, error: "oauth_not_configured", missing }, 503);
  }
  const { url: authUrl } = buildMercadoLivreAuthorizationUrl();
  return new Response(null, {
    status: 302,
    headers: {
      Location: authUrl,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

async function handleCallback(url: URL): Promise<Response> {
  const oauthError = (url.searchParams.get("error") ?? "").trim();
  if (oauthError) {
    logEvent("warn", "ml-oauth", "Autorização do Mercado Livre negada ou com erro", { error: safeOAuthText(oauthError, 120) });
    const description = url.searchParams.get("error_description") ?? "";
    return htmlResponse(
      "Autorização não concluída",
      description ? `O Mercado Livre retornou: ${description}` : "A autorização do Mercado Livre foi cancelada ou negada.",
      400,
    );
  }
  const code = (url.searchParams.get("code") ?? "").trim();
  const state = (url.searchParams.get("state") ?? "").trim();
  if (!code || !state) {
    return htmlResponse("Requisição inválida", "Os parâmetros code e state são obrigatórios.", 400);
  }
  try {
    await completeMercadoLivreOAuth(code, state);
    return htmlResponse(
      "Mercado Livre conectado",
      "A conta do Mercado Livre foi conectada ao Kupora com sucesso. Você já pode fechar esta página.",
      200,
    );
  } catch (error) {
    if (error instanceof MercadoLivreOAuthError) {
      if (error.status === 400 && error.code === "invalid_state") {
        return htmlResponse("Sessão expirada", "O estado OAuth é inválido ou expirou. Inicie a autorização novamente.", 400);
      }
      if (error.status === 503 && error.code === "oauth_not_configured") {
        return htmlResponse("Integração não configurada", "As variáveis OAuth do Mercado Livre não estão configuradas no servidor.", 503);
      }
      logEvent("warn", "ml-oauth", "Falha ao trocar código OAuth do Mercado Livre", {
        status: error.status,
        error: safeOAuthText(error.code, 120),
      });
      return htmlResponse(
        "Falha na autorização",
        "Não foi possível concluir a conexão com o Mercado Livre. Tente iniciar a autorização novamente.",
        502,
      );
    }
    logEvent("error", "ml-oauth", "Erro inesperado no callback OAuth do Mercado Livre", {
      error: safeOAuthText(error instanceof Error ? error.message : String(error), 200),
    });
    return htmlResponse("Erro interno", "Ocorreu um erro ao concluir a autorização.", 500);
  }
}

function handleStatus(request: Request, url: URL): Response {
  const denied = checkAdminAuthorization(request, url);
  if (denied) return denied;
  return jsonResponse({ ok: true, ...getMercadoLivreOAuthStatus() });
}

export async function handleMercadoLivreOAuthRequest(request: Request, url: URL): Promise<Response | null> {
  if (request.method !== "GET") return null;
  if (url.pathname === "/auth/mercadolivre") return handleStart(request, url);
  if (url.pathname === "/auth/mercadolivre/callback") return handleCallback(url);
  if (url.pathname === "/auth/mercadolivre/status") return handleStatus(request, url);
  return null;
}
