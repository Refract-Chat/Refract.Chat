import { GIF_PROVIDERS, isGifProvider, type GifProvider, type IGifSearchResponse } from "@refract-chat/sdk";

import InstanceSettingsService from "../services/instanceSettings";
import { sendError, sendSuccess } from "../lib/responseHelper";
import { appLogger } from "../middleware/logging";
import GifService, {
  DEFAULT_GIF_PAGE_SIZE,
  GifProviderError,
  gifProviders,
  MAX_GIF_PAGE,
  MAX_GIF_PAGE_SIZE,
  MIN_GIF_PAGE_SIZE,
  normalizeGifQuery,
} from "../services/gif";

/** A whole number within range, or the fallback when absent; null when invalid. */
function readInteger(value: unknown, fallback: number, min: number, max: number): number | null {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

const INVALID_PAGE_MESSAGE =
  `page must be a whole number from 1 to ${MAX_GIF_PAGE}, ` +
  `and limit from ${MIN_GIF_PAGE_SIZE} to ${MAX_GIF_PAGE_SIZE}`;

function readPage(query: Record<string, unknown>): { page: number; limit: number } | null {
  const page = readInteger(query.page, 1, 1, MAX_GIF_PAGE);
  const limit = readInteger(query.limit, DEFAULT_GIF_PAGE_SIZE, MIN_GIF_PAGE_SIZE, MAX_GIF_PAGE_SIZE);
  return page === null || limit === null ? null : { page, limit };
}

const INVALID_PROVIDER_MESSAGE = `provider must be one of: ${GIF_PROVIDERS.join(", ")}`;

/**
 * The provider a request is for: the one it names, or the instance's first.
 * "invalid" is an unknown name; null is one this instance does not offer.
 */
function readProvider(query: Record<string, unknown>, offered: GifProvider[]): GifProvider | "invalid" | null {
  if (query.provider === undefined || query.provider === "") return offered[0] ?? null;
  if (!isGifProvider(query.provider)) return "invalid";
  return offered.includes(query.provider) ? query.provider : null;
}

export default class GifController {
  static search = async (request, response, next) => {
    try {
      const { gifs } = await InstanceSettingsService.getEffective();
      const provider = readProvider(request.query, gifProviders(gifs));
      if (provider === "invalid") return sendError(response, "invalid_parameters", INVALID_PROVIDER_MESSAGE);
      if (!provider) {
        return sendError(response, "gifs_disabled", "GIF search is not available on this instance", 404);
      }

      const query = typeof request.query.q === "string" ? normalizeGifQuery(request.query.q) : "";
      if (query.length === 0) {
        return sendError(response, "search_query_required", "Type something to search for GIFs");
      }

      const page = readPage(request.query);
      if (!page) return sendError(response, "invalid_parameters", INVALID_PAGE_MESSAGE);

      const result = await GifService.search(provider, query, page.page, page.limit, gifs);
      return sendSuccess<IGifSearchResponse>(response, result);
    } catch (error) {
      if (error instanceof GifProviderError) {
        appLogger.warn(error.message);
        return sendError(response, "gif_provider_unavailable", "GIF search is unavailable right now", 502);
      }
      next(error);
    }
  };

  static trending = async (request, response, next) => {
    try {
      const { gifs } = await InstanceSettingsService.getEffective();
      const provider = readProvider(request.query, gifProviders(gifs));
      if (provider === "invalid") return sendError(response, "invalid_parameters", INVALID_PROVIDER_MESSAGE);
      if (!provider) {
        return sendError(response, "gifs_disabled", "GIF search is not available on this instance", 404);
      }

      const page = readPage(request.query);
      if (!page) return sendError(response, "invalid_parameters", INVALID_PAGE_MESSAGE);

      const result = await GifService.trending(provider, page.page, page.limit, gifs);
      return sendSuccess<IGifSearchResponse>(response, result);
    } catch (error) {
      if (error instanceof GifProviderError) {
        appLogger.warn(error.message);
        return sendError(response, "gif_provider_unavailable", "GIF search is unavailable right now", 502);
      }
      next(error);
    }
  };
}
