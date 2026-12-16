import type { IErrorCode, ISearchMessageHit } from "@refract-chat/sdk";

import database from "../../models";
import searchService, { type MessageSearchFilter, type MessageSearchSort } from "../lib/search";
import { toSearchableText } from "../lib/search/document";
import { appLogger } from "../middleware/logging";
import ChannelService from "./channel";
import MessageService from "./message";
import MessageSearchIndexService from "./messageSearchIndex";
import PermissionService from "./permission";
import ServerMemberService from "./serverMember";

const { Channel, ChannelMember } = database;

export const SEARCH_QUERY_MAX_LENGTH = 200;
export const SEARCH_PAGE_MAX = 50;
const SEARCH_PAGE_DEFAULT = 25;
// meili stops counting matches at 1000 by default; a page past that is always empty
const SEARCH_OFFSET_MAX = 1000;
const SORTS: MessageSearchSort[] = ["newest", "relevance"];

/** the engine is not reachable (yet); the request should get `search_unavailable` */
export class SearchUnavailableError extends Error {}

export interface MessageSearchParams {
  query: string;
  limit: number;
  offset: number;
  sort: MessageSearchSort;
}

type SearchScope = MessageSearchFilter["channels"];

/** a search's parameters from a request's query string, or the error to answer with */
export function readSearchParams(
  query: Record<string, unknown>,
): { params: MessageSearchParams } | { error: IErrorCode; message?: string } {
  const text = typeof query.q === "string" ? query.q.trim() : "";
  if (!text) return { error: "search_query_required" };
  if (text.length > SEARCH_QUERY_MAX_LENGTH) {
    return { error: "invalid_parameters", message: `Search using at most ${SEARCH_QUERY_MAX_LENGTH} characters.` };
  }

  const limit = query.limit === undefined ? SEARCH_PAGE_DEFAULT : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_PAGE_MAX) {
    return { error: "invalid_parameters", message: `Limit must be between 1 and ${SEARCH_PAGE_MAX}.` };
  }

  const offset = query.offset === undefined ? 0 : Number(query.offset);
  if (!Number.isInteger(offset) || offset < 0 || offset + limit > SEARCH_OFFSET_MAX) {
    return { error: "invalid_parameters", message: `Results past the first ${SEARCH_OFFSET_MAX} are not available.` };
  }

  const sort = (query.sort ?? "newest") as MessageSearchSort;
  if (!SORTS.includes(sort)) return { error: "invalid_parameters", message: "Sort by newest or relevance." };

  return { params: { query: text, limit, offset, sort } };
}

/**
 * Message search: asks the index for matching ids, then loads them from the
 * database and keeps only what the searcher may still see.
 *
 * The scope is passed to the index as a filter, but every result is checked
 * against it again here, along with whether the message still exists and is
 * not hidden. So the index being stale - a deleted message, a moderator's hide,
 * a channel the searcher lost access to - can only drop results, never leak.
 */
export default class MessageSearchService {
  /** one channel the route has already checked the user can view */
  static async channelScope(userId: number, channelId: number): Promise<SearchScope> {
    const clearedAt = await ChannelMember.findOne({ where: { channelId, userId }, attributes: ["clearedAt"] });
    return [{ channelId, after: clearedAt?.clearedAt ? new Date(clearedAt.clearedAt).getTime() : null }];
  }

  /** every server channel the user can view, and their direct messages from the point they last deleted each */
  static async userScope(userId: number): Promise<SearchScope> {
    const [serverIds, privateChannelIds] = await Promise.all([
      ServerMemberService.listServerIdsForUser(userId),
      ChannelService.listPrivateChannelIdsForUser(userId),
    ]);

    const [viewableByServer, memberships] = await Promise.all([
      Promise.all(serverIds.map((serverId) => PermissionService.getViewableChannelIds(serverId, [userId]))),
      privateChannelIds.length
        ? ChannelMember.findAll({
            where: { userId, channelId: privateChannelIds },
            attributes: ["channelId", "clearedAt"],
          })
        : [],
    ]);

    const scope: SearchScope = [];
    for (const viewable of viewableByServer) {
      for (const channelId of viewable.get(userId) ?? []) scope.push({ channelId, after: null });
    }
    for (const member of memberships) {
      scope.push({
        channelId: member.channelId,
        after: member.clearedAt ? new Date(member.clearedAt).getTime() : null,
      });
    }
    return scope;
  }

  static async search(
    scope: SearchScope,
    params: MessageSearchParams,
  ): Promise<{ items: ISearchMessageHit[]; estimatedTotal: number }> {
    if (!searchService.isReady) throw new SearchUnavailableError();
    if (scope.length === 0) return { items: [], estimatedTotal: 0 };

    let result;
    try {
      result = await searchService.engine.search({ ...params, filter: { channels: scope } });
    } catch (error) {
      appLogger.warn("[search] query failed", String(error));
      MessageSearchIndexService.recover();
      throw new SearchUnavailableError();
    }

    const messages = await MessageService.listByIdsWithAuthor(result.hits.map((hit) => hit.id));
    const messageById = new Map<number, any>(messages.map((message) => [message.id, message]));
    const channels = await Channel.findAll({
      where: { id: [...new Set(messages.map((message) => message.channelId))] },
      attributes: ["id", "name", "serverId"],
    });
    const channelById = new Map<number, any>(channels.map((channel) => [channel.id, channel]));
    const afterByChannel = new Map(scope.map((entry) => [entry.channelId, entry.after ?? null]));

    // in the index's order, which listByIdsWithAuthor does not keep
    const items = result.hits.flatMap((hit): ISearchMessageHit[] => {
      const message = messageById.get(hit.id);
      if (!message || message.hiddenReason) return [];
      if (!afterByChannel.has(message.channelId)) return [];
      const after = afterByChannel.get(message.channelId);
      if (after !== null && after !== undefined && !(message.createdAt > after)) return [];

      const channel = channelById.get(message.channelId);
      const serverId = channel?.serverId ?? null;
      return [
        {
          message: { ...message, serverId },
          channelName: serverId === null ? null : (channel?.name ?? null),
          // an edit the index has not caught up with moves the words
          matches: toSearchableText(message.content) === hit.content ? hit.matches : [],
        },
      ];
    });

    return { items, estimatedTotal: result.estimatedTotal };
  }
}
