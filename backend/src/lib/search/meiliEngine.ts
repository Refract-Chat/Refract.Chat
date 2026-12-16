import { ErrorStatusCode, Index, Meilisearch, type SearchParams } from "meilisearch";

import type {
  MessageSearchDocument,
  MessageSearchMatch,
  MessageSearchQuery,
  MessageSearchResult,
  SearchEngine,
} from "./engine";
import { compileMeiliFilter } from "./meiliFilter";

// a page of ids per request while reconciling; well under meili's own limits
const ID_PAGE = 10_000;

/**
 * Meilisearch reports match positions in UTF-8 bytes; the client highlights
 * JavaScript strings, which count UTF-16 units.
 */
export function bytesToStringOffsets(content: string, matches: Array<{ start: number; length: number }>) {
  const bytes = Buffer.from(content, "utf8");
  return matches.map((match): MessageSearchMatch => ({
    start: bytes.subarray(0, match.start).toString("utf8").length,
    length: bytes.subarray(match.start, match.start + match.length).toString("utf8").length,
  }));
}

export class MeiliSearchEngine implements SearchEngine {
  readonly name = "meili";

  private client: Meilisearch;
  private index: Index<MessageSearchDocument>;

  constructor(
    options: { host: string; apiKey?: string },
    private readonly indexUid: string,
    // older versions of this index, removed once this one is in place
    private readonly staleIndexPrefix: string,
  ) {
    this.client = new Meilisearch({ host: options.host, apiKey: options.apiKey });
    this.index = this.client.index<MessageSearchDocument>(indexUid);
  }

  async ensureIndex(): Promise<void> {
    try {
      await this.client.getIndex(this.indexUid);
    } catch (error) {
      // The SDK renamed its API error class; the response code is stable across versions.
      if (
        !(error instanceof Error) ||
        typeof error.cause !== "object" ||
        error.cause === null ||
        !("code" in error.cause) ||
        error.cause.code !== ErrorStatusCode.INDEX_NOT_FOUND
      ) {
        throw error;
      }
      await this.client.createIndex(this.indexUid, { primaryKey: "id" }).waitTask();
    }

    await this.index
      .updateSettings({
        searchableAttributes: ["content"],
        displayedAttributes: ["id", "content"],
        filterableAttributes: ["id", "channelId", "serverId", "authorId", "createdAt", "hasMedia"],
        sortableAttributes: ["createdAt", "id"],
        // sort first, so "newest" is newest rather than relevance with date as a tie break.
        // a search without a sort skips the rule and ranks on relevance alone
        rankingRules: ["sort", "words", "typo", "proximity", "attribute", "exactness"],
      })
      .waitTask();

    await this.dropStaleIndexes();
  }

  private async dropStaleIndexes(): Promise<void> {
    const { results } = await this.client.getIndexes({ limit: 1000 });
    for (const index of results) {
      if (index.uid !== this.indexUid && index.uid.startsWith(this.staleIndexPrefix)) {
        await this.client.deleteIndex(index.uid).waitTask();
      }
    }
  }

  async upsert(documents: MessageSearchDocument[]): Promise<void> {
    if (documents.length === 0) return;
    // always named: a write can be what creates the index (meilisearch lost its data while
    // this process ran), and with several fields ending in "id" it cannot guess the key
    await this.index.addDocuments(documents, { primaryKey: "id" });
  }

  async remove(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await this.index.deleteDocuments(ids);
  }

  async removeWhere(where: { channelId: number } | { serverId: number }): Promise<void> {
    const [field, value] = "channelId" in where ? ["channelId", where.channelId] : ["serverId", where.serverId];
    if (!Number.isSafeInteger(value)) throw new Error(`search removeWhere: ${field} must be an integer`);
    await this.index.deleteDocuments({ filter: `${field} = ${value}` });
  }

  async search(query: MessageSearchQuery): Promise<MessageSearchResult> {
    const filter = compileMeiliFilter(query.filter);
    if (filter === null) return { hits: [], estimatedTotal: 0 };

    const params: SearchParams = {
      filter,
      limit: query.limit,
      offset: query.offset,
      attributesToRetrieve: ["id", "content"],
      showMatchesPosition: true,
      ...(query.sort === "newest"
        ? // newest first only reads sensibly when every word matched
          { sort: ["createdAt:desc", "id:desc"], matchingStrategy: "all" as const }
        : { matchingStrategy: "last" as const }),
    };

    const response = await this.index.search(query.query, params);
    return {
      hits: response.hits.map((hit) => ({
        id: hit.id,
        content: hit.content ?? "",
        matches: bytesToStringOffsets(hit.content ?? "", hit._matchesPosition?.content ?? []),
      })),
      estimatedTotal: response.estimatedTotalHits ?? response.hits.length,
    };
  }

  async count(): Promise<number> {
    return (await this.index.getStats()).numberOfDocuments;
  }

  async maxId(): Promise<number> {
    const response = await this.index.search("", { sort: ["id:desc"], limit: 1, attributesToRetrieve: ["id"] });
    return response.hits[0]?.id ?? 0;
  }

  async listIds(from: number, to: number): Promise<number[]> {
    const ids: number[] = [];
    for (let offset = 0; ; offset += ID_PAGE) {
      const page = await this.index.getDocuments({
        filter: `id >= ${Math.floor(from)} AND id < ${Math.floor(to)}`,
        fields: ["id"],
        limit: ID_PAGE,
        offset,
      });
      ids.push(...page.results.map((document) => document.id));
      if (page.results.length < ID_PAGE) return ids;
    }
  }

  async idle(): Promise<void> {
    // asked of meilisearch rather than remembered: task ids start over when it loses its data.
    // this index's tasks run in order, so the newest one finishing means all have
    const { results } = await this.client.tasks.getTasks({
      indexUids: [this.indexUid],
      statuses: ["enqueued", "processing"],
      limit: 1,
    });
    if (results.length === 0) return;
    const task = await this.client.tasks.waitForTask(results[0].uid, { timeout: 60_000 });
    // writes are applied later; a rejected one only shows up on its task
    if (task.status === "failed") throw new Error(`search index write failed: ${task.error?.message ?? "unknown"}`);
  }

  async reset(): Promise<void> {
    await this.index.deleteAllDocuments().waitTask();
  }
}
