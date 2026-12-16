import { ISearchMessagesResponse } from "@refract-chat/sdk";

import { sendError, sendSuccess } from "../lib/responseHelper";
import MessageSearchService, { readSearchParams, SearchUnavailableError } from "../services/messageSearch";

type Scope = Awaited<ReturnType<typeof MessageSearchService.userScope>>;

async function answer(request, response, next, scopeFor: () => Promise<Scope>) {
  try {
    const read = readSearchParams(request.query);
    if ("error" in read) return sendError(response, read.error, read.message);

    const { items, estimatedTotal } = await MessageSearchService.search(await scopeFor(), read.params);
    return sendSuccess<ISearchMessagesResponse>(response, { items, estimatedTotal, query: read.params.query });
  } catch (error) {
    if (error instanceof SearchUnavailableError) return sendError(response, "search_unavailable", undefined, 503);
    next(error);
  }
}

export default class SearchController {
  /** every channel and direct message the user can view */
  static messages = async (request, response, next) => {
    const userId = request.user!.id;
    return answer(request, response, next, () => MessageSearchService.userScope(userId));
  };

  /** one channel; the route has checked `view_channel` */
  static channelMessages = async (request, response, next) => {
    const userId = request.user!.id;
    const channelId = Number(request.params.channelId);
    if (!Number.isSafeInteger(channelId) || channelId <= 0) {
      return sendError(response, "invalid_parameters", "invalid channel id");
    }
    return answer(request, response, next, () => MessageSearchService.channelScope(userId, channelId));
  };
}
