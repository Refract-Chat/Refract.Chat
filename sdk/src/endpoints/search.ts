import { RESTClient } from "../client.js";
import { ISearchMessagesResponse } from "../types/index.js";

export interface ISearchMessagesOptions {
  limit?: number;
  offset?: number;
  /** newest first (the default), or best match first */
  sort?: "newest" | "relevance";
  /** lets a search box drop a query the user has already typed past */
  signal?: AbortSignal;
}

export const searchMessagesParams = (query: string, options: ISearchMessagesOptions) => ({
  q: query,
  limit: options.limit,
  offset: options.offset,
  sort: options.sort,
});

/** search across everything the user can read; see `api.message.searchChannel` for one channel */
export class SearchEndpoint {
  constructor(private client: RESTClient) {}

  /** every channel and direct message the user can view */
  async messages(query: string, options: ISearchMessagesOptions = {}): Promise<ISearchMessagesResponse> {
    return this.client.get<ISearchMessagesResponse>(`/search/messages`, {
      params: searchMessagesParams(query, options),
      signal: options.signal,
    });
  }
}
