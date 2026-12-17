import { getDb } from "./db";

export type LogLevel = "info" | "warn" | "error";

/** Remove padrões de credenciais de qualquer texto que possa ir para log ou resposta. */
export function redact(input: unknown): string {
  return String(input ?? "")
    .replace(/mlk_[A-Za-z0-9_-]+/g, "mlk_***")
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot***")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, "$1***")
    .replace(/(Signature=)[a-f0-9]+/gi, "$1***")
    .replace(/(Credential=)[^,\s]+/gi, "$1***");
}

export function logEvent(level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>): void {
  const cleanMessage = redact(message).slice(0, 1000);
  let cleanMeta: string | null = null;
  if (meta) {
    try {
      cleanMeta = redact(JSON.stringify(meta)).slice(0, 4000);
    } catch {
      cleanMeta = null;
    }
  }
  try {
    getDb()
      .query("INSERT INTO logs (created_at, level, scope, message, meta_json) VALUES (?, ?, ?, ?, ?)")
      .run(new Date().toISOString(), level, scope, cleanMessage, cleanMeta);
  } catch {
    // Logging nunca deve derrubar o fluxo principal.
  }
  if (process.env.KUPORA_QUIET === "1") return;
  const line = `[${new Date().toISOString()}] [${level}] [${scope}] ${cleanMessage}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export function listLogs(limit = 100, level?: string): Array<Record<string, unknown>> {
  const db = getDb();
  const safeLimit = Math.min(Math.max(limit, 1), 500);
  if (level && ["info", "warn", "error"].includes(level)) {
    return db.query("SELECT * FROM logs WHERE level = ? ORDER BY id DESC LIMIT ?").all(level, safeLimit) as Array<Record<string, unknown>>;
  }
  return db.query("SELECT * FROM logs ORDER BY id DESC LIMIT ?").all(safeLimit) as Array<Record<string, unknown>>;
}
