import { RESTClient } from "../client.js";
import type { GifProvider } from "../gifs.js";
import { IGifSearchResponse } from "../types/index.js";

export interface IGifSearchOptions {
  /** one of the instance's `gifs.providers`; the instance picks when omitted */
  provider?: GifProvider;
  /** from the previous page's `nextPage`; the first page is 1 */
  page?: number;
  limit?: number;
  /** lets a picker drop a search the user has already typed past */
  signal?: AbortSignal;
}

/**
 * GIF search, through the instance.
 *
 * Only available when the instance reports `gifs.enabled`; otherwise every
 * call is refused with `gifs_disabled`.
 */
export class GifEndpoint {
  constructor(private client: RESTClient) {}

  async search(query: string, options: IGifSearchOptions = {}): Promise<IGifSearchResponse> {
    return this.client.get<IGifSearchResponse>(`/gifs/search`, {
      params: { q: query, provider: options.provider, page: options.page, limit: options.limit },
      signal: options.signal,
    });
  }

  /**
   * What the picker shows before anything has been typed. gifgooder has no
   * trending, so it lists its newest instead.
   */
  async trending(options: IGifSearchOptions = {}): Promise<IGifSearchResponse> {
    return this.client.get<IGifSearchResponse>(`/gifs/trending`, {
      params: { provider: options.provider, page: options.page, limit: options.limit },
      signal: options.signal,
    });
  }
}
