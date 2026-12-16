import path from "node:path";

/**
 * Where the packaged app's page comes from, what counts as that page, and
 * where links out of it may go.
 *
 * The page is served from the app's own scheme, refract://app, rather than
 * loaded as a file. A file:// page has no origin a web page can name: an
 * activity framed in it is told its messages come from "null", and cannot
 * answer them (postMessage refuses "null" as a target), so activities that
 * check who framed them would never connect. refract://app is an ordinary
 * origin, and only this app serves it.
 */
export const APP_SCHEME = "refract";
export const APP_ORIGIN = `${APP_SCHEME}://app`;
export const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

/**
 * What the scheme may do, as an https page could: fetch (the noise
 * suppressor's model), module scripts, workers and audio worklets, media
 * streamed from it, and the cache for compiled scripts. "secure" makes the page
 * a secure context, which the microphone, camera and notifications need.
 */
export const APP_SCHEME_PRIVILEGES = {
  standard: true,
  secure: true,
  supportFetchAPI: true,
  corsEnabled: true,
  stream: true,
  codeCache: true,
} as const;

/**
 * Sent with everything the scheme serves: nothing may show the app in a frame.
 * An activity is a page in a frame of the app's, and could otherwise frame the
 * app itself, signed in, to trick clicks out of someone.
 */
export const APP_RESPONSE_HEADERS = {
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
} as const;

/**
 * The file in the frontend's build a refract://app address stands for, or null
 * for anything that is not one: another host, credentials, a path that leaves
 * the build or cannot be decoded. The page's own routes are in its hash, so
 * every real address names a file.
 */
export function appFilePath(requestUrl: string, root: string): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.host !== "app" || url.username || url.password) return null;
  let relative: string;
  try {
    relative = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (relative.includes("\0") || relative.includes("\\")) return null;
  relative = relative.replace(/^\/+/, "") || "index.html";
  const base = path.resolve(root);
  const file = path.resolve(base, relative);
  return file.startsWith(base + path.sep) ? file : null;
}

/**
 * Whether a frame inside the app's page may go to an address: web pages (an
 * activity), and the documents a web page makes for its own frames (blank,
 * srcdoc, data: and its own blobs), as in a browser. Never the app's own
 * scheme, a blob the app's page made, a local file, or anything else.
 */
export function frameMayLoad(url: string): boolean {
  try {
    const parsed = new URL(url);
    switch (parsed.protocol) {
      case "https:":
      case "http:":
      case "about:":
      case "data:":
        return true;
      case "blob:":
        return /^https?:\/\//i.test(parsed.pathname);
      default:
        return false;
    }
  } catch {
    return false;
  }
}

/**
 * Whether an address is the app's own page: the Vite dev server in
 * development, otherwise refract://app/index.html. Node gives a
 * scheme it does not know an opaque origin, so refract://app is matched by its
 * parts rather than by URL.origin.
 */
export function isTrustedRendererUrl(value: string, development: boolean): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (development) return url.protocol === "http:" && url.origin === "http://localhost:3001";
    return url.protocol === `${APP_SCHEME}:` && url.host === "app" && url.pathname === "/index.html";
  } catch {
    return false;
  }
}

/** a link the page opens, if it is a plain web address: it goes to the system's browser */
export function externalWebUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
