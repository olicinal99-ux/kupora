import { httpRequest, IntegrationError } from "../http";

export interface TelegramApiResponse {
  ok: boolean;
  result?: any;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

/** Chamada genérica à Bot API. A URL contém o token e nunca deve ser logada. */
export async function telegramApi(
  token: string,
  method: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 15_000,
  signal?: AbortSignal,
): Promise<TelegramApiResponse> {
  const result = await httpRequest(
    "telegram",
    `https://api.telegram.org/bot${token}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    { timeoutMs, signal },
  );
  const data = result.data as TelegramApiResponse | null;
  if (data && typeof data.ok === "boolean") return data;
  return {
    ok: false,
    error_code: result.status,
    description: `Resposta inválida da API do Telegram (HTTP ${result.status})`,
  };
}

export async function testTelegram(values: { botToken: string; botUsername?: string }): Promise<{ status: "connected"; message: string }> {
  if (!values.botToken) {
    throw new IntegrationError("TELEGRAM_NOT_CONFIGURED", "Informe o token do bot gerado no @BotFather.");
  }
  const response = await telegramApi(values.botToken, "getMe", {}, 12_000);
  if (!response.ok || !response.result?.id) {
    const description = response.description ?? `HTTP ${response.error_code ?? "?"}`;
    if (response.error_code === 401 || /unauthorized/i.test(description)) {
      throw new IntegrationError("TELEGRAM_AUTH", "Token do bot recusado pelo Telegram. Confira o token do @BotFather.", description, response.error_code);
    }
    throw new IntegrationError("TELEGRAM_API_ERROR", "O Telegram não confirmou o bot. Tente novamente.", description, response.error_code);
  }
  const expected = (values.botUsername ?? "").replace(/^@/, "").toLowerCase();
  const actual = String(response.result.username ?? "");
  if (expected && actual.toLowerCase() !== expected) {
    throw new IntegrationError(
      "TELEGRAM_USERNAME_MISMATCH",
      `O token pertence ao bot @${actual}, diferente de @${expected}. Ajuste o username ou use o token correto.`,
    );
  }
  return { status: "connected", message: `Bot @${actual} conectado via Bot API.` };
}
