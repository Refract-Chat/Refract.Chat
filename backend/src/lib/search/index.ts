import { MEILI_INDEX_PREFIX, MEILI_MASTER_KEY, MEILI_URL } from "../const";
import { appLogger } from "../../middleware/logging";
import type { SearchEngine } from "./engine";
import { MeiliSearchEngine } from "./meiliEngine";
import { MemorySearchEngine } from "./memoryEngine";

export * from "./engine";

/**
 * Bump when the document shape or index settings change. The new version is
 * built as a separate index from the database, and the old one dropped.
 */
export const SEARCH_INDEX_VERSION = 1;

// tests and e2e use the in-memory engine unless pointed at a Meilisearch
const IN_MEMORY_ENVS = new Set(["test", "e2e"]);

const MAX_RETRY_MS = 30_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Owns the search engine and whether it can be used yet.
 *
 * Search is required, but chat never waits on it: until the index answers,
 * searches report `search_unavailable` and index writes are skipped - the
 * reconcile pass picks up whatever changed in the meantime.
 */
class SearchService {
  private engineInstance: SearchEngine | null = null;
  private connecting: Promise<void> | null = null;
  private ready = false;
  private pending = new Set<Promise<void>>();

  /** throws when search is not configured; called at startup so a missing MEILI_URL is caught early */
  assertConfigured(): void {
    if (!MEILI_URL && !IN_MEMORY_ENVS.has(process.env.NODE_ENV ?? "")) {
      throw new Error(
        "MEILI_URL is not set: message search needs a Meilisearch instance (see https://refract.chat/docs/configure/services#message-search)",
      );
    }
  }

  get engine(): SearchEngine {
    if (!this.engineInstance) {
      this.assertConfigured();
      this.engineInstance = MEILI_URL
        ? new MeiliSearchEngine(
            { host: MEILI_URL, apiKey: MEILI_MASTER_KEY },
            `${MEILI_INDEX_PREFIX}messages_v${SEARCH_INDEX_VERSION}`,
            `${MEILI_INDEX_PREFIX}messages_v`,
          )
        : new MemorySearchEngine();
    }
    return this.engineInstance;
  }

  get isReady(): boolean {
    return this.ready;
  }

  /** put the index in place, retrying with backoff until the engine answers */
  connect(): Promise<void> {
    if (!this.connecting) this.connecting = this.connectWithRetry();
    return this.connecting;
  }

  private async connectWithRetry(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.engine.ensureIndex();
        this.ready = true;
        appLogger.info(`[search] ${this.engine.name} index ready`);
        return;
      } catch (error) {
        const delay = Math.min(MAX_RETRY_MS, 1000 * 2 ** attempt);
        appLogger.warn(`[search] index unavailable, retrying in ${delay / 1000}s`, String(error));
        await sleep(delay);
      }
    }
  }

  /**
   * Apply an index write in the background. Never throws and never holds up
   * the request that caused it; a failure is logged and left to reconcile.
   */
  write(label: string, task: (engine: SearchEngine) => Promise<void>): void {
    if (!this.ready) return;
    const run = task(this.engine).catch((error) => {
      appLogger.warn(`[search] ${label} failed, reconcile will retry`, String(error));
    });
    this.pending.add(run);
    void run.finally(() => this.pending.delete(run));
  }

  /** wait for background writes to reach the engine and be applied; for tests */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
    if (this.ready) await this.engine.idle();
  }

  async resetForTests(): Promise<void> {
    await this.idle();
    if (this.ready) await this.engine.reset();
  }
}

const searchService = new SearchService();
export default searchService;
