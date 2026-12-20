import { getDb, nowIso } from "./db";

export interface RuntimeSettings {
  paused: boolean;
  dedupeHours: number;
  rateLimitPerHour: number;
  adminTelegramIds: string;
}

const DEFAULTS: RuntimeSettings = {
  paused: false,
  dedupeHours: 24,
  rateLimitPerHour: 20,
  adminTelegramIds: "",
};

export function getSetting(key: string): string | null {
  const row = getDb().query("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | null;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  getDb()
    .query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

export function getRuntimeSettings(): RuntimeSettings {
  return {
    paused: getSetting("paused") === "true",
    dedupeHours: clampInt(Number(getSetting("dedupeHours") ?? DEFAULTS.dedupeHours), 1, 168),
    rateLimitPerHour: clampInt(Number(getSetting("rateLimitPerHour") ?? DEFAULTS.rateLimitPerHour), 1, 1000),
    adminTelegramIds: getSetting("adminTelegramIds") ?? DEFAULTS.adminTelegramIds,
  };
}

export function saveRuntimeSettings(patch: Partial<Record<keyof RuntimeSettings, unknown>>): RuntimeSettings {
  if (typeof patch.paused === "boolean") setSetting("paused", patch.paused ? "true" : "false");
  if (patch.dedupeHours !== undefined) {
    const value = Number(patch.dedupeHours);
    if (!Number.isFinite(value)) throw new Error("dedupeHours inválido");
    setSetting("dedupeHours", String(clampInt(value, 1, 168)));
  }
  if (patch.rateLimitPerHour !== undefined) {
    const value = Number(patch.rateLimitPerHour);
    if (!Number.isFinite(value)) throw new Error("rateLimitPerHour inválido");
    setSetting("rateLimitPerHour", String(clampInt(value, 1, 1000)));
  }
  if (patch.adminTelegramIds !== undefined) {
    const raw = String(patch.adminTelegramIds ?? "").trim();
    if (raw && !/^[0-9,\s]+$/.test(raw)) {
      throw new Error("IDs de administradores devem conter apenas números separados por vírgula");
    }
    setSetting("adminTelegramIds", raw.replace(/\s+/g, ""));
  }
  return getRuntimeSettings();
}

/** Lista efetiva de admins: configuração do painel tem prioridade sobre o .env. */
export function getAdminTelegramIds(): string[] {
  const fromSetting = (getSetting("adminTelegramIds") ?? "").trim();
  const raw = fromSetting || (process.env.ADMIN_TELEGRAM_IDS ?? "").trim();
  return [...new Set(raw.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean))];
}

export function isTelegramAdmin(telegramId: string | number): boolean {
  return getAdminTelegramIds().includes(String(telegramId));
}

export function setPaused(paused: boolean): void {
  setSetting("paused", paused ? "true" : "false");
  setSetting("pausedUpdatedAt", nowIso());
}

/** Minutos para apagar automaticamente a mensagem do usuário; null = desligado. */
export function getAutoDeleteMinutes(telegramId: string | number): number | null {
  const raw = getSetting(`autoDeleteMinutes:${String(telegramId)}`);
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

export function setAutoDeleteMinutes(telegramId: string | number, minutes: number | null): void {
  const value = minutes && Number.isFinite(minutes) && minutes > 0 ? clampInt(minutes, 1, 1440) : 0;
  setSetting(`autoDeleteMinutes:${String(telegramId)}`, String(value));
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}
