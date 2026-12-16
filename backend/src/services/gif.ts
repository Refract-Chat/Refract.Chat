import { gifMediaUrl, gifPathFromUrl, gifToken, type GifProvider, type IGifResult } from "@refract-chat/sdk";

import InstanceSettingsService from "./instanceSettings";
import { GifConfig } from "../../types/config";
import { appLogger } from "../middleware/logging";
import storage from "../redis/redis";

const KLIPY_API_BASE = "https://api.klipy.com/api/v1";

import {
  MAX_GIF_QUERY_LENGTH,
  MIN_GIF_PAGE_SIZE,
  MAX_GIF_PAGE_SIZE,
  DEFAULT_GIF_PAGE_SIZE,
  MAX_GIF_PAGE,
} from "@refract-chat/sdk";
export {
  MAX_GIF_QUERY_LENGTH,
  MIN_GIF_PAGE_SIZE,
  MAX_GIF_PAGE_SIZE,
  DEFAULT_GIF_PAGE_SIZE,
  MAX_GIF_PAGE,
} from "@refract-chat/sdk";

// results change slowly, and a popular search typed by a whole server at once
// should cost one request against the key's quota rather than one per person
const SEARCH_CACHE_SECONDS = 10 * 60;
const TRENDING_CACHE_SECONDS = 5 * 60;
const cachePrefix = (provider: GifProvider) => `gif_cache:${provider}:v3`;

const REQUEST_TIMEOUT_MS = 5000;

// the rendition a message draws, and the one the picker grid shows, best first.
// webp is far smaller than gif for the same animation
const MESSAGE_RENDITIONS = ["md", "sm", "hd"] as const;
const PREVIEW_RENDITIONS = ["sm", "xs", "md"] as const;
const FORMATS = ["webp", "gif"] as const;

/** The provider failed, timed out, or answered with something unusable. */
export class GifProviderError extends Error {}

export interface IGifPage {
  results: IGifResult[];
  nextPage: number | null;
}

interface IKlipyMedia {
  url?: unknown;
  width?: unknown;
  height?: unknown;
}

interface IKlipyItem {
  slug?: unknown;
  title?: unknown;
  // "ad" items are sponsored placements mixed into results
  type?: unknown;
  file?: Record<string, Record<string, IKlipyMedia | undefined> | undefined>;
}

interface IKlipyResponse {
  result?: boolean;
  data?: { data?: IKlipyItem[]; current_page?: number; has_next?: boolean };
}

interface IGifgooderItem {
  guid?: unknown;
  name?: unknown;
  description?: unknown;
  // the animated webp; `thumb` is a still and is not used
  media?: IKlipyMedia;
}

interface IGifgooderResponse {
  results?: IGifgooderItem[];
  // the offset of the next page, as a string; null on the last page
  next?: unknown;
}

/**
 * The providers that can be searched: those with a key, in the order a picker
 * offers them (gifgooder, Refract's own library, ahead of KLIPY), and none
 * while GIF search is switched off.
 */
export function gifProviders(
  config: Pick<GifConfig, "enabled" | "apiKey" | "gifgooderOrigin" | "gifgooderToken">,
): GifProvider[] {
  if (!config.enabled) return [];
  const providers: GifProvider[] = [];
  if (config.gifgooderOrigin && config.gifgooderToken) providers.push("gifgooder");
  if (config.apiKey) providers.push("klipy");
  return providers;
}

/** Lowercased and single spaced, so the cache is shared by trivially different searches. */
export function normalizeGifQuery(query: string): string {
  return query.trim().replace(/\s+/g, " ").toLowerCase().slice(0, MAX_GIF_QUERY_LENGTH);
}

function toDimension(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
}

/** The first usable rendition in order of preference, as a path on KLIPY's media host. */
function pickRendition(
  item: IKlipyItem,
  sizes: readonly string[],
): { path: string; width: number; height: number } | null {
  for (const size of sizes) {
    for (const format of FORMATS) {
      const media = item.file?.[size]?.[format];
      const path = gifPathFromUrl(media?.url, "klipy");
      const width = toDimension(media?.width);
      const height = toDimension(media?.height);
      if (path && width && height) return { path, width, height };
    }
  }
  return null;
}

/** Turn one KLIPY result into what a client needs, or null if it cannot be shown. */
function klipyToGifResult(item: IKlipyItem): IGifResult | null {
  if (item.type !== "gif" || typeof item.slug !== "string" || item.slug.length === 0) return null;

  const display = pickRendition(item, MESSAGE_RENDITIONS);
  const preview = pickRendition(item, PREVIEW_RENDITIONS);
  if (!display || !preview) return null;

  let token: string;
  try {
    token = gifToken({ provider: "klipy", ...display });
  } catch {
    // a size the token format cannot carry
    return null;
  }

  return {
    provider: "klipy",
    id: item.slug,
    title: typeof item.title === "string" ? item.title.trim() : "",
    token,
    width: display.width,
    height: display.height,
    previewUrl: gifMediaUrl({ provider: "klipy", path: preview.path })!,
    previewWidth: preview.width,
    previewHeight: preview.height,
  };
}

/** Turn one gifgooder item into what a client needs, or null if it cannot be shown. */
function gifgooderToGifResult(item: IGifgooderItem, origin: string): IGifResult | null {
  if (typeof item.guid !== "string" || item.guid.length === 0) return null;

  const origins = { gifgooder: origin };
  const path = gifPathFromUrl(item.media?.url, "gifgooder", origins);
  const width = toDimension(item.media?.width);
  const height = toDimension(item.media?.height);
  if (!path || !width || !height) return null;

  // the token names gifgooder's host, so any instance's clients can load it from there
  const gif = { provider: "gifgooder" as const, host: new URL(origin).host, path, width, height };
  let token: string;
  try {
    token = gifToken(gif);
  } catch {
    // a size or host the token format cannot carry
    return null;
  }

  const previewUrl = gifMediaUrl(gif);
  if (!previewUrl) return null;

  const description = typeof item.description === "string" ? item.description.trim() : "";
  return {
    provider: "gifgooder",
    id: item.guid,
    title: description || (typeof item.name === "string" ? item.name : ""),
    token,
    width,
    height,
    // its animated webp is a few KB, so the picker plays the same file a message does
    previewUrl,
    previewWidth: width,
    previewHeight: height,
  };
}

async function readCache(key: string): Promise<IGifPage | null> {
  try {
    return (await storage.getRedis(key)) as IGifPage | null;
  } catch (error) {
    // a cache miss, not a failure
    appLogger.warn("gif cache read failed", error);
    return null;
  }
}

async function writeCache(key: string, page: IGifPage, seconds: number): Promise<void> {
  try {
    await storage.putRedisTTL(key, page, seconds);
  } catch (error) {
    appLogger.warn("gif cache write failed", error);
  }
}

async function fetchKlipy(
  endpoint: "search" | "trending",
  params: Record<string, string>,
  page: number,
  limit: number,
  config: GifConfig,
): Promise<IGifPage> {
  if (!config.apiKey) throw new GifProviderError("no gif api key configured");

  // klipy takes the key as a path segment, so this url is a secret and is
  // deliberately never logged
  const url = new URL(`${KLIPY_API_BASE}/${encodeURIComponent(config.apiKey)}/gifs/${endpoint}`);
  url.search = new URLSearchParams({
    ...params,
    page: String(page),
    per_page: String(limit),
    content_filter: config.contentFilter,
  }).toString();

  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), redirect: "error" });
  } catch (error) {
    // Provider/transport errors can contain the URL, whose path includes the key.
    throw new GifProviderError(`klipy ${endpoint} request failed`);
  }

  let body: IKlipyResponse | null = null;
  try {
    body = (await response.json()) as IKlipyResponse;
  } catch {
    // reported below
  }

  // a wrong key comes back as 404 with result: false
  if (!response.ok || !body || body.result === false) {
    throw new GifProviderError(`klipy ${endpoint} answered ${response.status}`);
  }

  const items = body.data?.data;
  if (!Array.isArray(items)) throw new GifProviderError(`klipy ${endpoint} answered without results`);

  const results = items.map(klipyToGifResult).filter((gif): gif is IGifResult => gif !== null);
  const nextPage = body.data?.has_next && page < MAX_GIF_PAGE ? page + 1 : null;

  return { results, nextPage };
}

// how much of what gifgooder sent goes in a log line
const LOGGED_CHARS = 500;

/** A bounded piece of what gifgooder sent, for the log, without the token should it be echoed back. */
function excerpt(value: unknown, token: string): string {
  const text = (typeof value === "string" ? value : JSON.stringify(value)) ?? "";
  const clean = text.split(token).join("[token]");
  return clean.length > LOGGED_CHARS ? `${clean.slice(0, LOGGED_CHARS)}…` : clean;
}

/** fetch hides why it failed in `cause` (ECONNREFUSED, ENOTFOUND, a bad certificate, ...). */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  const detail = cause?.code ?? cause?.message;
  return detail ? `${error.name}: ${error.message} (${detail})` : `${error.name}: ${error.message}`;
}

/**
 * gifgooder pages by offset, and an empty query lists everything newest first.
 *
 * Its token is a header and its url has nothing secret in it, so unlike
 * KLIPY's, what it answers is described in full when something is wrong.
 */
async function fetchGifgooder(query: string, page: number, limit: number, config: GifConfig): Promise<IGifPage> {
  const { gifgooderOrigin: origin, gifgooderToken: token } = config;
  if (!origin || !token) throw new GifProviderError("gifgooder is not configured");

  const url = new URL(`${origin}/api/v1/search`);
  url.search = new URLSearchParams({ q: query, limit: String(limit), pos: String((page - 1) * limit) }).toString();

  // the search words are the member's, so only where the request went is logged
  const where = `${url.origin}${url.pathname}`;

  let response: Response;
  try {
    // never follow a redirect with the token attached
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: "error",
    });
  } catch (error) {
    throw new GifProviderError(`gifgooder request to ${where} failed: ${describeError(error)}`);
  }

  const text = await response.text().catch(() => "");
  let body: IGifgooderResponse | null = null;
  try {
    body = JSON.parse(text) as IGifgooderResponse;
  } catch {
    // reported below
  }

  // a missing, expired or revoked token comes back as 401
  if (!response.ok || !body) {
    throw new GifProviderError(`gifgooder ${where} answered ${response.status}: ${excerpt(text, token)}`);
  }

  const items = body.results;
  if (!Array.isArray(items)) {
    throw new GifProviderError(`gifgooder ${where} answered without a results list: ${excerpt(text, token)}`);
  }

  const mapped = items.map((item) => gifgooderToGifResult(item, origin));
  const results = mapped.filter((gif): gif is IGifResult => gif !== null);

  appLogger.debug(`gifgooder answered ${items.length} items, ${results.length} usable, next ${String(body.next)}`);
  if (results.length < items.length) {
    // the likeliest reason a search shows nothing: what it sent is not what is accepted
    const unusable = items.find((_, index) => mapped[index] === null);
    appLogger.warn(
      `gifgooder answered ${items.length} items but ${results.length} were usable. A GIF's media must be ` +
        `${origin}/media-files/<lowercase pack>/<lowercase name>.webp, with a guid, a width and a height. ` +
        `First unusable: ${excerpt(unusable, token)}`,
    );
  }

  const nextPage = typeof body.next === "string" && page < MAX_GIF_PAGE ? page + 1 : null;

  return { results, nextPage };
}

export default class GifService {
  static async search(
    provider: GifProvider,
    query: string,
    page = 1,
    limit = DEFAULT_GIF_PAGE_SIZE,
    config?: GifConfig,
  ): Promise<IGifPage> {
    return this.page(provider, "search", normalizeGifQuery(query), page, limit, config);
  }

  /** gifgooder has no trending, so its first page stands in: the newest GIFs. */
  static async trending(
    provider: GifProvider,
    page = 1,
    limit = DEFAULT_GIF_PAGE_SIZE,
    config?: GifConfig,
  ): Promise<IGifPage> {
    return this.page(provider, "trending", "", page, limit, config);
  }

  private static async page(
    provider: GifProvider,
    endpoint: "search" | "trending",
    query: string,
    page: number,
    limit: number,
    config?: GifConfig,
  ): Promise<IGifPage> {
    config ??= (await InstanceSettingsService.getEffective()).gifs;

    // only KLIPY filters what it returns
    const key = [
      cachePrefix(provider),
      endpoint,
      ...(provider === "klipy" ? [config.contentFilter] : []),
      limit,
      page,
      ...(endpoint === "search" ? [query] : []),
    ].join(":");

    const cached = await readCache(key);
    if (cached) return cached;

    const result =
      provider === "gifgooder"
        ? await fetchGifgooder(query, page, limit, config)
        : await fetchKlipy(endpoint, endpoint === "search" ? { q: query } : {}, page, limit, config);
    await writeCache(key, result, endpoint === "search" ? SEARCH_CACHE_SECONDS : TRENDING_CACHE_SECONDS);
    return result;
  }
}
