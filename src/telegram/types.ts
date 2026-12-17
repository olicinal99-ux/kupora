export type BotState = "running" | "stopped" | "error" | "not_configured" | "disabled";

export interface BotStatus {
  state: BotState;
  username: string;
  lastPollAt: string | null;
  lastError: string | null;
  startedAt: string | null;
  mcpVerified: boolean;
}
