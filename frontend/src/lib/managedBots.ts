import { api } from "@refract-chat/sdk";

/**
 * The bots in a server that someone manages, by their user ids, as the server
 * answers. An owner or administrator manages every bot; a member with Create
 * bots only the ones they created, which only the server's bot list tells.
 *
 * Kept for a short while per person and server, so opening a bot's menu again
 * asks once rather than every time.
 */
const KEEP_MS = 30_000;
const cache = new Map<string, { at: number; userIds: Promise<Set<number>> }>();

export function managedBotUserIds(serverId: number, viewerId: number): Promise<Set<number>> {
  const key = `${viewerId}:${serverId}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < KEEP_MS) return cached.userIds;
  const userIds = api.bots.list(serverId).then(({ bots }) => new Set(bots.map((bot) => bot.userId)));
  // a failed answer isn't kept, so the next menu asks again
  userIds.catch(() => cache.delete(key));
  cache.set(key, { at: Date.now(), userIds });
  return userIds;
}

/** A bot was created or removed here: the next question goes to the server. */
export function forgetManagedBots(serverId: number) {
  for (const key of cache.keys()) if (key.endsWith(`:${serverId}`)) cache.delete(key);
}
