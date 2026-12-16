const MAX_CACHED_CHANNELS = 32;
const MAX_INACTIVE_MESSAGES = 200;

/**
 * Reopening a recent conversation can reuse its history snapshot. Background
 * traffic must not turn that convenience into a permanent inbox of payloads.
 * Visible history is never truncated; evicted snapshots load afresh on return.
 */
/** the channel shown, or every channel shown (the main view and a split pane) */
export type ActiveChannels = number | null | ReadonlySet<number>;

const isActive = (channelId: number, active: ActiveChannels) =>
  typeof active === "number" || active === null ? channelId === active : active.has(channelId);

export class MessageHistoryCache<T extends { items: readonly unknown[] }> {
  private readonly entries = new Map<number, T>();
  private readonly maxChannels: number;
  private readonly maxInactiveMessages: number;
  private readonly onEvict?: (channelId: number) => void;

  /** `onEvict` hears of every snapshot the cache drops itself, rather than through `delete` */
  constructor(
    maxChannels = MAX_CACHED_CHANNELS,
    maxInactiveMessages = MAX_INACTIVE_MESSAGES,
    onEvict?: (channelId: number) => void,
  ) {
    this.maxChannels = Math.max(1, maxChannels);
    this.maxInactiveMessages = Math.max(1, maxInactiveMessages);
    this.onEvict = onEvict;
  }

  private evict(channelId: number): void {
    if (this.entries.delete(channelId)) this.onEvict?.(channelId);
  }

  get size(): number {
    return this.entries.size;
  }

  get(channelId: number): T | undefined {
    const entry = this.entries.get(channelId);
    if (entry) {
      this.entries.delete(channelId);
      this.entries.set(channelId, entry);
    }
    return entry;
  }

  set(channelId: number, entry: T, active: ActiveChannels): void {
    this.entries.delete(channelId);
    this.entries.set(channelId, entry);
    while (this.entries.size > this.maxChannels) {
      const oldest = [...this.entries.keys()].find((id) => !isActive(id, active));
      if (oldest === undefined) break;
      this.evict(oldest);
    }
  }

  delete(channelId: number): boolean {
    return this.entries.delete(channelId);
  }

  forEach(callback: (entry: T, channelId: number) => void): void {
    this.entries.forEach(callback);
  }

  /** Background arrivals invalidate a snapshot instead of retaining its payload. */
  acceptsLiveMessage(channelId: number, active: ActiveChannels): boolean {
    if (isActive(channelId, active)) return true;
    this.evict(channelId);
    return false;
  }

  /** A long visible history can be discarded once its reader moves elsewhere. */
  releaseInactive(active: ActiveChannels): void {
    for (const [channelId, entry] of [...this.entries]) {
      if (!isActive(channelId, active) && entry.items.length > this.maxInactiveMessages) this.evict(channelId);
    }
  }
}
