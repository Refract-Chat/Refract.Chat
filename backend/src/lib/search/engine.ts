/**
 * The contract between message search and whatever indexes it.
 *
 * The index only answers "which message ids match, best first". MariaDB stays
 * the source of truth: results are loaded from it and re-checked, so a stale
 * index can cost a missing result but never shows something that was deleted,
 * hidden or is out of the searcher's reach.
 */

/** one message as the index holds it */
export interface MessageSearchDocument {
  id: number;
  channelId: number;
  /** 0 for a direct message, so it can still be filtered on */
  serverId: number;
  /** Null for server events and messages whose author's account was removed. */
  authorId: number | null;
  /** epoch ms */
  createdAt: number;
  /** the content with tokens blanked out, the same length as the original */
  content: string;
  hasMedia: boolean;
}

/**
 * Which messages a search may see. Each channel is listed explicitly; `after`
 * limits one to messages newer than a moment (a direct message whose history
 * the searcher deleted).
 */
export interface MessageSearchFilter {
  channels: Array<{ channelId: number; after?: number | null }>;
  authorId?: number;
  before?: number;
  after?: number;
}

export type MessageSearchSort = "newest" | "relevance";

export interface MessageSearchQuery {
  query: string;
  filter: MessageSearchFilter;
  limit: number;
  offset: number;
  sort: MessageSearchSort;
}

/** where a query matched, in UTF-16 offsets (JavaScript string indices) into `content` */
export interface MessageSearchMatch {
  start: number;
  length: number;
}

export interface MessageSearchHit {
  id: number;
  /** the content as indexed, to tell whether the matches still line up */
  content: string;
  matches: MessageSearchMatch[];
}

export interface MessageSearchResult {
  hits: MessageSearchHit[];
  estimatedTotal: number;
}

export interface SearchEngine {
  readonly name: "meili" | "memory";

  /** create the index if it is missing, and apply its settings */
  ensureIndex(): Promise<void>;

  upsert(documents: MessageSearchDocument[]): Promise<void>;
  remove(ids: number[]): Promise<void>;
  removeWhere(where: { channelId: number } | { serverId: number }): Promise<void>;

  search(query: MessageSearchQuery): Promise<MessageSearchResult>;

  count(): Promise<number>;
  /** the highest id indexed, 0 when empty */
  maxId(): Promise<number>;
  /** the ids indexed in `[from, to)` */
  listIds(from: number, to: number): Promise<number[]>;

  /** wait for queued writes to be applied; for tests and the reconcile pass */
  idle(): Promise<void>;
  /** drop everything; for tests */
  reset(): Promise<void>;
}
