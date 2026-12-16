/** A server's one welcome destination. Missing, disabled or malformed settings return null. */
export function getServerWelcomeChannelId(config: string | null | undefined): number | null {
  try {
    const value = JSON.parse(config || "{}")?.welcomeChannelId;
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}
