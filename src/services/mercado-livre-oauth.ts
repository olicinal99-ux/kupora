import { createHash, randomBytes } from "node:crypto";
import { getDb, nowIso } from "../db";
import { logEvent, redact } from "../logger";
import { openJson, sealJson } from "../vault";
import { getIntegrationValues } from "./integrations";

const ML_AUTH_URL = "https://auth.mercadolivre.com.br/authorization";
const ML_TOKEN_URL = "https://api.mercadolibre.com/oauth/token";
const PROVIDER = "mercadolivre";
const STATE_TTL_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 30 * 60_000;
const REFRESH_INTERVAL_MS = 5 * 60_000;

interface OAuthTokenRow {
  provider: string;
  access_token_enc: string;
  refresh_token_enc: string;
  expires_at: string | null;
  connected_at: string | null;
  updated_at: string;
  account_id: string | null;
  last_error: string | null;
}

interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
}

interface MlTokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  user_id?: unknown;
}

export class MercadoLivreOAuthError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string) {
    super(`OAuth Mercado Livre falhou (${status}): ${code}`);
    this.name = "MercadoLivreOAuthError";
    this.status = status;
    this.code = code;
  }
}

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

export function safeOAuthText(value: unknown, max = 200): string {
  return redact(String(value ?? ""))
    .replace(/access_token|refresh_token/gi, "token")
    .slice(0, max);
}

export function getMercadoLivreOAuthConfig(): { clientId: string; clientSecret: string; redirectUri: string } {
  let fallback: Record<string, string> = {};
  try {
    fallback = getIntegrationValues("mercado_livre");
  } catch {
    fallback = {};
  }
  return {
    clientId: env("ML_CLIENT_ID") || String(fallback.clientId ?? "").trim(),
    clientSecret: env("ML_CLIENT_SECRET") || String(fallback.clientSecret ?? "").trim(),
    redirectUri: env("ML_REDIRECT_URI"),
  };
}

function getTokenRow(): OAuthTokenRow | null {
  return (getDb().query("SELECT * FROM oauth_tokens WHERE provider = ?").get(PROVIDER) as OAuthTokenRow | null) ?? null;
}

function openSecret(blob: string): string {
  if (!blob) return "";
  try {
    const value = openJson<string>(blob);
    return typeof value === "string" ? value : "";
  } catch (error) {
    logEvent("error", "ml-oauth", "Não foi possível abrir o token OAuth armazenado", {
      error: error instanceof Error ? error.message : String(error),
    });
    return "";
  }
}

function readTokens(row: OAuthTokenRow | null): OAuthTokens {
  if (!row) return { accessToken: "", refreshToken: "" };
  return {
    accessToken: openSecret(row.access_token_enc),
    refreshToken: openSecret(row.refresh_token_enc),
  };
}

function saveTokens(input: {
  accessToken: string;
  refreshToken: string;
  expiresAt: string | null;
  accountId?: string | null;
  lastError?: string | null;
  connectedAt?: string;
}): void {
  const now = nowIso();
  getDb()
    .query(
      `INSERT INTO oauth_tokens
         (provider, access_token_enc, refresh_token_enc, expires_at, connected_at, updated_at, account_id, last_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET
         access_token_enc = excluded.access_token_enc,
         refresh_token_enc = excluded.refresh_token_enc,
         expires_at = excluded.expires_at,
         updated_at = excluded.updated_at,
         account_id = COALESCE(excluded.account_id, oauth_tokens.account_id),
         last_error = excluded.last_error,
         connected_at = CASE WHEN excluded.connected_at IS NOT NULL THEN excluded.connected_at ELSE oauth_tokens.connected_at END`,
    )
    .run(
      PROVIDER,
      input.accessToken ? sealJson(input.accessToken) : "",
      input.refreshToken ? sealJson(input.refreshToken) : "",
      input.expiresAt,
      input.connectedAt ?? null,
      now,
      input.accountId ?? null,
      input.lastError ?? null,
    );
}

/** Importa tokens iniciais das variáveis de ambiente somente quando ainda não há tokens salvos. */
export function seedMercadoLivreTokensFromEnv(): void {
  const row = getTokenRow();
  const accessToken = env("ML_ACCESS_TOKEN");
  const refreshToken = env("ML_REFRESH_TOKEN");
  if (!accessToken && !refreshToken) return;
  const current = readTokens(row);
  if (current.accessToken || current.refreshToken) return;
  saveTokens({ accessToken, refreshToken, expiresAt: null, connectedAt: nowIso(), lastError: null });
  logEvent("info", "ml-oauth", "Tokens do Mercado Livre importados das variáveis de ambiente.");
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function createState(): string {
  const state = randomBytes(32).toString("base64url");
  const db = getDb();
  const now = Date.now();
  db.query("DELETE FROM oauth_states WHERE expires_at <= ?").run(new Date(now).toISOString());
  db.query("INSERT INTO oauth_states (state_hash, created_at, expires_at) VALUES (?, ?, ?)").run(
    sha256(state),
    new Date(now).toISOString(),
    new Date(now + STATE_TTL_MS).toISOString(),
  );
  return state;
}

function consumeState(state: string): boolean {
  if (!state) return false;
  const db = getDb();
  const key = sha256(state);
  const row = db.query("SELECT expires_at FROM oauth_states WHERE state_hash = ?").get(key) as { expires_at: string } | null;
  db.query("DELETE FROM oauth_states WHERE state_hash = ?").run(key);
  if (!row) return false;
  return Date.parse(row.expires_at) > Date.now();
}

async function requestToken(params: Record<string, string>): Promise<MlTokenResponse> {
  let response: Response;
  try {
    response = await fetch(ML_TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const code = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "network_error";
    throw new MercadoLivreOAuthError(502, code);
  }

  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }
  let data: MlTokenResponse | null = null;
  try {
    data = text ? (JSON.parse(text) as MlTokenResponse) : null;
  } catch {
    data = null;
  }

  if (!response.ok) {
    const rawCode = (data as Record<string, unknown> | null)?.error ?? (data as Record<string, unknown> | null)?.message ?? `http_${response.status}`;
    throw new MercadoLivreOAuthError(response.status, safeOAuthText(rawCode, 120));
  }
  if (!data || typeof data.access_token !== "string" || !data.access_token) {
    throw new MercadoLivreOAuthError(502, "invalid_token_response");
  }
  return data;
}

function expiryFromResponse(data: MlTokenResponse): string | null {
  const expiresIn = Number(data.expires_in);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) return null;
  return new Date(Date.now() + expiresIn * 1000).toISOString();
}

export function buildMercadoLivreAuthorizationUrl(): { url: string; state: string } {
  const config = getMercadoLivreOAuthConfig();
  const state = createState();
  const url = new URL(ML_AUTH_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  return { url: url.toString(), state };
}

export async function completeMercadoLivreOAuth(code: string, state: string): Promise<void> {
  if (!consumeState(state)) {
    throw new MercadoLivreOAuthError(400, "invalid_state");
  }
  const config = getMercadoLivreOAuthConfig();
  if (!config.clientId || !config.clientSecret || !config.redirectUri) {
    throw new MercadoLivreOAuthError(503, "oauth_not_configured");
  }
  const data = await requestToken({
    grant_type: "authorization_code",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    redirect_uri: config.redirectUri,
  });
  const accessToken = String(data.access_token ?? "");
  const refreshToken = typeof data.refresh_token === "string" ? data.refresh_token : "";
  if (!accessToken || !refreshToken) {
    throw new MercadoLivreOAuthError(502, "invalid_token_response");
  }
  const accountId = data.user_id !== undefined && data.user_id !== null ? String(data.user_id) : null;
  saveTokens({
    accessToken,
    refreshToken,
    expiresAt: expiryFromResponse(data),
    accountId,
    lastError: null,
    connectedAt: nowIso(),
  });
  logEvent("info", "ml-oauth", "Conta do Mercado Livre conectada via OAuth 2.0.");
}

let refreshInFlight: Promise<string | null> | null = null;

export async function refreshMercadoLivreAccessToken(): Promise<string | null> {
  const row = getTokenRow();
  const tokens = readTokens(row);
  if (!tokens.refreshToken) throw new MercadoLivreOAuthError(400, "refresh_token_missing");
  const config = getMercadoLivreOAuthConfig();
  if (!config.clientId || !config.clientSecret) {
    throw new MercadoLivreOAuthError(503, "oauth_not_configured");
  }
  try {
    const data = await requestToken({
      grant_type: "refresh_token",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: tokens.refreshToken,
    });
    const accessToken = String(data.access_token ?? "");
    if (!accessToken) throw new MercadoLivreOAuthError(502, "invalid_token_response");
    const refreshToken = typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : tokens.refreshToken;
    const accountId = data.user_id !== undefined && data.user_id !== null ? String(data.user_id) : null;
    saveTokens({
      accessToken,
      refreshToken,
      expiresAt: expiryFromResponse(data),
      accountId,
      lastError: null,
    });
    logEvent("info", "ml-oauth", "Token do Mercado Livre renovado com sucesso.");
    return accessToken;
  } catch (error) {
    const code = error instanceof MercadoLivreOAuthError ? `${error.status}_${error.code}` : "unexpected_error";
    const current = getTokenRow();
    const existing = readTokens(current);
    if (current) {
      saveTokens({
        accessToken: existing.accessToken,
        refreshToken: existing.refreshToken,
        expiresAt: current.expires_at,
        accountId: current.account_id,
        lastError: safeOAuthText(code, 200),
      });
    }
    logEvent("warn", "ml-oauth", "Falha ao renovar token do Mercado Livre", { error: safeOAuthText(code, 200) });
    throw error;
  }
}

/** Retorna um access_token válido, renovando antes do vencimento quando necessário. */
export async function getValidMercadoLivreAccessToken(): Promise<string | null> {
  const row = getTokenRow();
  if (!row) return null;
  const tokens = readTokens(row);
  const expiresMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
  const expiring = !Number.isFinite(expiresMs) || expiresMs - Date.now() <= REFRESH_MARGIN_MS;
  if (tokens.accessToken && !expiring) return tokens.accessToken;
  if (!tokens.refreshToken) return tokens.accessToken || null;
  if (!refreshInFlight) {
    refreshInFlight = refreshMercadoLivreAccessToken()
      .then((token) => token)
      .catch(() => null)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  const refreshed = await refreshInFlight;
  return refreshed ?? (tokens.accessToken || null);
}

export function getMercadoLivreOAuthStatus(): {
  provider: "mercadolivre";
  connected: boolean;
  expiresAt: string | null;
  updatedAt: string | null;
} {
  const row = getTokenRow();
  const tokens = readTokens(row);
  return {
    provider: "mercadolivre",
    connected: Boolean(tokens.accessToken || tokens.refreshToken),
    expiresAt: row?.expires_at ?? null,
    updatedAt: row?.updated_at ?? null,
  };
}

/** Inicia a renovação periódica e retorna uma função para parar o timer. */
export function startMercadoLivreTokenRefresh(): () => void {
  seedMercadoLivreTokensFromEnv();
  const tick = () => {
    const row = getTokenRow();
    if (!row) return;
    const tokens = readTokens(row);
    if (!tokens.refreshToken) return;
    const expiresMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
    const expiring = !Number.isFinite(expiresMs) || expiresMs - Date.now() <= REFRESH_MARGIN_MS;
    if (!expiring || refreshInFlight) return;
    refreshInFlight = refreshMercadoLivreAccessToken()
      .then((token) => token)
      .catch(() => null)
      .finally(() => {
        refreshInFlight = null;
      });
    void refreshInFlight;
  };
  tick();
  const timer = setInterval(tick, REFRESH_INTERVAL_MS);
  return () => clearInterval(timer);
}
