import type {
  MessageSearchDocument,
  MessageSearchMatch,
  MessageSearchQuery,
  MessageSearchResult,
  SearchEngine,
} from "./engine";
import { matchesFilter } from "./meiliFilter";

const WORD = /[\p{L}\p{N}_]+/gu;

const terms = (text: string): string[] => text.toLocaleLowerCase().match(WORD) ?? [];

/**
 * A stand-in for Meilisearch in tests and e2e, so neither needs one running.
 *
 * Deliberately simple: every query word must start a word of the message, case
 * insensitively - no typos, no ranking beyond match count. The filter is the
 * same predicate the Meili filter is built to express, so scope and permission
 * behaviour is what tests exercise; Meili's relevance is not.
 */
export class MemorySearchEngine implements SearchEngine {
  readonly name = "memory";

  private documents = new Map<number, MessageSearchDocument>();

  async ensureIndex(): Promise<void> {}

  async upsert(documents: MessageSearchDocument[]): Promise<void> {
    for (const document of documents) this.documents.set(document.id, { ...document });
  }

  async remove(ids: number[]): Promise<void> {
    for (const id of ids) this.documents.delete(id);
  }

  async removeWhere(where: { channelId: number } | { serverId: number }): Promise<void> {
    for (const [id, document] of this.documents) {
      if ("channelId" in where ? document.channelId === where.channelId : document.serverId === where.serverId) {
        this.documents.delete(id);
      }
    }
  }

  async search(query: MessageSearchQuery): Promise<MessageSearchResult> {
    const wanted = terms(query.query);
    if (wanted.length === 0) return { hits: [], estimatedTotal: 0 };

    const found: Array<{ document: MessageSearchDocument; matches: MessageSearchMatch[] }> = [];
    for (const document of this.documents.values()) {
      if (!matchesFilter(document, query.filter)) continue;

      const matches: MessageSearchMatch[] = [];
      const seen = new Set<string>();
      for (const word of document.content.matchAll(WORD)) {
        const lower = word[0].toLocaleLowerCase();
        const term = wanted.find((candidate) => lower.startsWith(candidate));
        if (!term) continue;
        seen.add(term);
        matches.push({ start: word.index!, length: term.length });
      }
      if (wanted.every((term) => seen.has(term))) found.push({ document, matches });
    }

    const newest = (a: MessageSearchDocument, b: MessageSearchDocument) => b.createdAt - a.createdAt || b.id - a.id;
    found.sort((a, b) =>
      query.sort === "newest"
        ? newest(a.document, b.document)
        : b.matches.length - a.matches.length || newest(a.document, b.document),
    );

    return {
      hits: found.slice(query.offset, query.offset + query.limit).map(({ document, matches }) => ({
        id: document.id,
        content: document.content,
        matches,
      })),
      estimatedTotal: found.length,
    };
  }

  async count(): Promise<number> {
    return this.documents.size;
  }

  async maxId(): Promise<number> {
    let max = 0;
    for (const id of this.documents.keys()) max = Math.max(max, id);
    return max;
  }

  async listIds(from: number, to: number): Promise<number[]> {
    return [...this.documents.keys()].filter((id) => id >= from && id < to);
  }

  async idle(): Promise<void> {}

  async reset(): Promise<void> {
    this.documents.clear();
  }
}
