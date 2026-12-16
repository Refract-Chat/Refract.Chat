type OrderedMessage = { id: number; createdAt: number | string };

export function messageTimestamp(message: OrderedMessage): number {
  if (typeof message.createdAt === "number") return message.createdAt;
  const timestamp = new Date(message.createdAt).getTime();
  return Number.isFinite(timestamp) ? timestamp : 0;
}

/** REST pages and live arrivals share a stable order, even when timestamps tie. */
export function orderMessages<T extends OrderedMessage>(items: T[]): T[] {
  return [...items].sort((a, b) => messageTimestamp(a) - messageTimestamp(b) || a.id - b.id);
}

/** Keep existing fields when a newer partial copy of a message arrives. */
export function mergeMessages<T extends OrderedMessage>(items: T[], incoming: T[]): T[] {
  const byId = new Map(items.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, { ...byId.get(message.id), ...message });
  return orderMessages(Array.from(byId.values()));
}

/** whether `a` comes after `b` in that order */
export function isLaterMessage(a: OrderedMessage, b: OrderedMessage): boolean {
  const at = messageTimestamp(a);
  const bt = messageTimestamp(b);
  return at > bt || (at === bt && a.id > b.id);
}

/** the latest of some messages, or null for none */
export function newestMessage<T extends OrderedMessage>(items: readonly T[]): T | null {
  return items.reduce<T | null>(
    (latest, message) => (!latest || isLaterMessage(message, latest) ? message : latest),
    null,
  );
}
