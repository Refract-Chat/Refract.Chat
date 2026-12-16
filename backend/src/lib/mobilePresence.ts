import { parseMobilePlatform, type IMobilePlatform } from "@refract-chat/sdk";

/** Background phones and bots cannot replace the device a person is actually using. */
export function activeMobilePlatform(
  clients: Iterable<{ isBot?: boolean; foreground?: boolean; lastActiveAt?: number; mobilePlatform?: unknown }>,
): IMobilePlatform | null {
  let latest = -1;
  let platform: IMobilePlatform | null = null;
  for (const client of clients) {
    if (client.isBot || client.foreground === false) continue;
    const at = Number(client.lastActiveAt) || 0;
    const candidate = parseMobilePlatform(client.mobilePlatform);
    // A desktop wins a tie rather than a phone left open in the background.
    if (at > latest || (at === latest && candidate === null)) {
      latest = at;
      platform = candidate;
    }
  }
  return platform;
}
