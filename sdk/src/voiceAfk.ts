/** Seconds without keyboard, pointer or voice activity before showing AFK. Zero disables it. */
export const SERVER_AFK_TIMEOUTS = [0, 60, 300, 600, 900, 1800, 3600] as const;
export const DEFAULT_SERVER_AFK_TIMEOUT_SECONDS = 300;

export function isServerAfkTimeout(value: unknown): value is number {
  return typeof value === "number" && SERVER_AFK_TIMEOUTS.some((timeout) => timeout === value);
}

export function getServerAfkTimeout(config: string | null | undefined): number {
  try {
    const value = JSON.parse(config || "{}")?.afkTimeoutSeconds;
    return isServerAfkTimeout(value) ? value : DEFAULT_SERVER_AFK_TIMEOUT_SECONDS;
  } catch {
    return DEFAULT_SERVER_AFK_TIMEOUT_SECONDS;
  }
}
