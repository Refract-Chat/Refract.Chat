import type { ISearchMessagesOptions, ISearchMessagesResponse } from "@refract-chat/sdk";

type HistoryMessage = { id: number; channelId: number; content: string; createdAt: number };
type HarnessChannel = { id: number; name?: string | null; serverId?: number | null };

/**
 * Message search over a harness's own histories, shaped like the server's
 * answer: newest first, with where each match is. Every request is recorded.
 */
export function createSearchMock(histories: Map<number, HistoryMessage[]>, channels: HarnessChannel[]) {
  const requests: Array<{ scope: number | "everywhere"; query: string; offset: number }> = [];

  const search = (scope: number | "everywhere", query: string, options: ISearchMessagesOptions = {}) => {
    const offset = options.offset ?? 0;
    const limit = options.limit ?? 25;
    requests.push({ scope, query, offset });

    const needle = query.toLocaleLowerCase();
    const found = [...histories.entries()]
      .filter(([channelId]) => scope === "everywhere" || channelId === scope)
      .flatMap(([, items]) => items)
      .filter((item) => item.content.toLocaleLowerCase().includes(needle))
      .sort((a, b) => b.createdAt - a.createdAt);

    return {
      items: found.slice(offset, offset + limit).map((item) => {
        const channel = channels.find((candidate) => candidate.id === item.channelId);
        const serverId = channel?.serverId ?? null;
        return {
          message: { ...item, serverId },
          channelName: serverId === null ? null : (channel?.name ?? null),
          matches: [{ start: item.content.toLocaleLowerCase().indexOf(needle), length: needle.length }],
        };
      }),
      estimatedTotal: found.length,
      query,
    } as unknown as ISearchMessagesResponse;
  };

  return {
    requests,
    messages: async (query: string, options?: ISearchMessagesOptions) => search("everywhere", query, options),
    searchChannel: async (channelId: number, query: string, options?: ISearchMessagesOptions) =>
      search(channelId, query, options),
  };
}
