import { resolve } from "node:path";

export const ROOT_DIR = resolve(import.meta.dir, "..");
export const TZ = "America/Sao_Paulo";

export function dataDir(): string {
  return resolve(ROOT_DIR, process.env.DATA_DIR ?? "data");
}

export function masterKey(): string {
  const key = process.env.KUPORA_MASTER_KEY?.trim() ?? "";
  if (!key) throw new Error("KUPORA_MASTER_KEY ausente no ambiente");
  return key;
}

/** Modo somente-bot (Render): escuta em todas as interfaces por padrão. */
export function botHost(): string {
  return process.env.HOST?.trim() || "0.0.0.0";
}

/** Modo somente-bot: Render espera a porta 10000 quando PORT não é definida. */
export function botPort(): number {
  const port = Number(process.env.PORT || 10000);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 10000;
}
