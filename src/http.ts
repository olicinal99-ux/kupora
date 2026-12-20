/** Limita a taxa de chamadas por provedor externo (uma por vez, com intervalo mínimo). */
const providerChains = new Map<string, Promise<void>>();
const providerLastCall = new Map<string, number>();
const MIN_GAP_MS: Record<string, number> = {
  shopee: 300,
  amazon: 350,
  celx: 250,
  ml_affiliate: 1000,
};

export async function withProviderLimit<T>(provider: string, fn: () => Promise<T>): Promise<T> {
  const previous = providerChains.get(provider) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  providerChains.set(provider, previous.then(() => gate));
  await previous;
  try {
    const last = providerLastCall.get(provider) ?? 0;
    const gap = MIN_GAP_MS[provider] ?? 200;
    const wait = last + gap - Date.now();
    if (wait > 0) await sleep(wait);
    providerLastCall.set(provider, Date.now());
    return await fn();
  } finally {
    release();
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface HttpResult {
  status: number;
  ok: boolean;
  data: any;
  text: string;
  headers: Headers;
}

export class IntegrationError extends Error {
  code: string;
  userMessage: string;
  status?: number;

  constructor(code: string, userMessage: string, technical?: string, status?: number) {
    super(technical || userMessage);
    this.name = "IntegrationError";
    this.code = code;
    this.userMessage = userMessage;
    this.status = status;
  }
}

/**
 * Executa uma chamada HTTP com timeout e limite por provedor.
 * Não faz retry automático de POST para não duplicar mutações (ex.: geração de link).
 */
export async function httpRequest(
  provider: string,
  url: string,
  init: RequestInit,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<HttpResult> {
  return withProviderLimit(provider, async () => {
    let response: Response;
    try {
      const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 20_000);
      const signal = options.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;
      response = await fetch(url, {
        ...init,
        signal,
      });
    } catch (error) {
      const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new IntegrationError(
        isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        "O serviço não respondeu a tempo. Tente novamente em instantes.",
        error instanceof Error ? error.message : String(error),
      );
    }
    let text = "";
    try {
      text = await response.text();
    } catch {
      text = "";
    }
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: response.status, ok: response.ok, data, text, headers: response.headers };
  });
}
