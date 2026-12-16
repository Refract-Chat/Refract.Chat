interface Message {
  id: number;
}

interface MessageJumpSource {
  getMessages: () => readonly Message[];
  loadLatest: () => Promise<readonly Message[]>;
  loadOlder: () => Promise<readonly Message[]>;
  isCurrent: () => boolean;
}

/** A resumed app may not have received the notification's message over its socket yet. */
export async function findMessageForJump(
  messageId: number,
  source: MessageJumpSource,
  maxOlderPages = 10,
): Promise<"found" | "missing" | "cancelled"> {
  const found = () => source.getMessages().some((message) => message.id === messageId);
  if (!source.isCurrent()) return "cancelled";
  if (found()) return "found";

  // Refresh before looking backwards: notification targets are often newer than the cache.
  const latest = await source.loadLatest();
  if (!source.isCurrent()) return "cancelled";
  if (latest.some((message) => message.id === messageId) || found()) return "found";

  for (let page = 0; page < maxOlderPages; page++) {
    const older = await source.loadOlder();
    if (!source.isCurrent()) return "cancelled";
    if (older.some((message) => message.id === messageId) || found()) return "found";
    if (older.length === 0) break;
  }
  return "missing";
}
