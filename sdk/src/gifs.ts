/**
 * GIFs inside message text.
 *
 * A GIF is a token in the message body rather than an attachment, so it sits
 * wherever it was put among the words around it, and survives editing,
 * quoting and forwarding exactly as a mention does:
 *
 *   look at this <gif:klipy/ii/c3a19a0b747a76e98651f2b9a3cca5ff/c4/80/XtfNihJm.webp:356x200> lol
 *
 * KLIPY gives every rendition its own random file name, so a GIF cannot be
 * found again from its id alone; the token carries the path of the rendition a
 * message shows, always under KLIPY's one fixed media host.
 *
 * gifgooder is run by each instance's operator, so its token names the host
 * that serves it, after `@`:
 *
 *   <gif:gifgooder@gifs.example.com/default/wtf.webp:200x158>
 *
 * Every instance relays the token unchanged and every client loads it straight
 * from that host over https, without needing to know how the sender's instance
 * is set up. Its path is its pack and file name, `<pack>/<name>.webp`, served
 * from `/media-files/`.
 *
 * The size is carried so a client can reserve the space before the image
 * loads, and the conversation does not jump as each GIF arrives.
 */

import { LITERAL_PATTERN_SOURCE } from "./codeLanguages.js";
import { isInstanceDomain } from "./guid.js";

export type GifProvider = "klipy" | "gifgooder";

/** In the order a picker offers them. */
export const GIF_PROVIDERS: readonly GifProvider[] = ["gifgooder", "klipy"];

export function isGifProvider(value: unknown): value is GifProvider {
  return (GIF_PROVIDERS as readonly unknown[]).includes(value);
}

export interface GifReference {
  provider: GifProvider;
  /** gifgooder's host (and port), served over https; absent for KLIPY */
  host?: string;
  /** path of the rendition on the provider's media host, without a leading slash */
  path: string;
  width: number;
  height: number;
}

export interface MessageGif extends GifReference {
  token: string;
  start: number;
  end: number;
}

export const KLIPY_MEDIA_ORIGIN = "https://static.klipy.com";

/** The media hosts that are the instance's to choose, as it reports them. */
export interface GifOrigins {
  /** gifgooder's origin, with no trailing slash; its media and its api are on the same host */
  gifgooder?: string | null;
}

// a handful of plain segments ending in an image file name. no dots, percent
// signs or empty segments, so nothing can climb out of the path or re-encode
// its way out of the host
const GIF_PATH_SOURCE = "(?:[A-Za-z0-9_-]{1,64}\\/){0,7}[A-Za-z0-9_-]{1,64}\\.(?:gif|webp)";
// what each provider's paths may look like, which is narrower than that
const GIF_PATH_PATTERNS: Record<GifProvider, RegExp> = {
  klipy: new RegExp(`^${GIF_PATH_SOURCE}$`),
  // a lowercase slug, under a lowercase pack slug (gifgooder serves one without from its default pack)
  gifgooder: /^(?:[a-z0-9][a-z0-9_-]{0,63}\/)?[a-z0-9][a-z0-9_-]{0,63}\.webp$/,
};
const GIF_DIMENSION_SOURCE = "[1-9]\\d{0,3}";
const MAX_GIF_DIMENSION = 9999;

/** A canonical HTTP(S) origin, never credentials, a path, or a query. */
function validOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") && url.origin === value && isInstanceDomain(url.host)
    );
  } catch {
    return false;
  }
}

/** gifgooder names its host and KLIPY never does. */
function validHost(provider: GifProvider, host: string | undefined): boolean {
  return provider === "gifgooder" ? isInstanceDomain(host) : host === undefined;
}

/** Code and escaped text stay literal, as they do for mentions. */
export function parseGifs(content: string): MessageGif[] {
  const pattern = new RegExp(
    `${LITERAL_PATTERN_SOURCE}|` +
      `<gif:(${GIF_PROVIDERS.join("|")})(?:@([a-z0-9.:-]{1,196}))?\\/(${GIF_PATH_SOURCE}):(${GIF_DIMENSION_SOURCE})x(${GIF_DIMENSION_SOURCE})>`,
    "g",
  );
  const gifs: MessageGif[] = [];

  for (const match of content.matchAll(pattern)) {
    if (!match[1]) continue;
    const provider = match[1] as GifProvider;
    // plain text to everything that reads tokens, as for any other malformed one
    if (!GIF_PATH_PATTERNS[provider].test(match[3]) || !validHost(provider, match[2])) continue;
    gifs.push({
      provider,
      ...(match[2] !== undefined ? { host: match[2] } : {}),
      path: match[3],
      width: Number(match[4]),
      height: Number(match[5]),
      token: match[0],
      start: match.index!,
      end: match.index! + match[0].length,
    });
  }

  return gifs;
}

export function gifToken(gif: GifReference): string {
  if (!isGifProvider(gif.provider)) throw new Error("Unknown GIF provider");
  if (!GIF_PATH_PATTERNS[gif.provider].test(gif.path)) throw new Error("Invalid GIF path");
  if (!validHost(gif.provider, gif.host)) throw new Error("Invalid GIF host");

  const width = Math.round(gif.width);
  const height = Math.round(gif.height);
  if (!(width >= 1 && width <= MAX_GIF_DIMENSION && height >= 1 && height <= MAX_GIF_DIMENSION)) {
    throw new Error("Invalid GIF size");
  }

  const host = gif.host === undefined ? "" : `@${gif.host}`;
  return `<gif:${gif.provider}${host}/${gif.path}:${width}x${height}>`;
}

function mediaOrigin(provider: GifProvider, origins?: GifOrigins): string | null {
  return provider === "gifgooder" ? (origins?.gifgooder ?? null) : KLIPY_MEDIA_ORIGIN;
}

/** Where to fetch a GIF from, or null when its token does not name a usable host. */
export function gifMediaUrl(gif: Pick<GifReference, "provider" | "path" | "host">): string | null {
  if (!isGifProvider(gif.provider) || !GIF_PATH_PATTERNS[gif.provider].test(gif.path)) return null;
  if (!validHost(gif.provider, gif.host)) return null;
  if (gif.provider === "klipy") return `${KLIPY_MEDIA_ORIGIN}/${gif.path}`;
  const origin = `https://${gif.host}`;
  return validOrigin(origin) ? `${origin}/media-files/${gif.path}` : null;
}

/** The path for a url on `origin`, or null for anything but a plain file on it. */
function pathOnOrigin(url: URL, origin: string, provider: GifProvider): string | null {
  if (url.origin !== origin) return null;
  // gifgooder's urls end `?v=<hash>`, a cache-buster the url built back from the
  // path has no need of, so the query is dropped rather than refused
  if (provider === "gifgooder") return /^\/media-files\/(.+)$/.exec(url.pathname)?.[1] ?? null;
  return url.search ? null : url.pathname.replace(/^\//, "");
}

/**
 * The token path for a media url, or null when the url is not a plain image on
 * the provider's media host. Used on the way in, so a url that could not be
 * turned back into the same url is never offered to anyone.
 */
export function gifPathFromUrl(value: unknown, provider: GifProvider, origins?: GifOrigins): string | null {
  const origin = mediaOrigin(provider, origins);
  if (typeof value !== "string" || origin === null) return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.hash || url.username || url.password) return null;

  const path = pathOnOrigin(url, origin, provider);
  return path !== null && GIF_PATH_PATTERNS[provider].test(path) ? path : null;
}

/** Swap every GIF for a word, for places that can only show text. */
export function replaceGifTokens(content: string, replacement = "GIF"): string {
  let out = content;
  for (const gif of parseGifs(content).reverse()) {
    out = out.slice(0, gif.start) + replacement + out.slice(gif.end);
  }
  return out;
}
