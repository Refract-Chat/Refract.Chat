import type { IChannelTypingUser } from "./types/socket.js";

export const TYPING_TIMEOUT_MS = 6_000;

const typingNameCollator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Sort the names actually shown, including emoji, independently of typing activity or client locale. */
export function sortTypingNames(names: readonly string[]): string[] {
  // Collation can equate distinct names; break ties so activity never decides their order.
  return [...names].sort((a, b) => typingNameCollator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** A full channel snapshot, with each person's expiry kept independent of other typists. */
export function createTypingTracker(onChange: (users: IChannelTypingUser[]) => void) {
  let users: IChannelTypingUser[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publish = () => {
    clearTimeout(timer);
    const now = Date.now();
    users = users.filter((user) => user.expiresAt! > now);
    onChange(users);
    if (users.length) timer = setTimeout(publish, Math.min(...users.map((user) => user.expiresAt!)) - now);
  };
  return {
    replace(next: IChannelTypingUser[], serverNow = Date.now()) {
      const now = Date.now();
      users = next.map((user) => ({
        ...user,
        expiresAt:
          now + Math.min(TYPING_TIMEOUT_MS, Math.max(0, (user.expiresAt ?? serverNow + TYPING_TIMEOUT_MS) - serverNow)),
      }));
      publish();
    },
    remove(userId: number) {
      users = users.filter((user) => user.userId !== userId);
      publish();
    },
    dispose() {
      clearTimeout(timer);
      users = [];
    },
  };
}
