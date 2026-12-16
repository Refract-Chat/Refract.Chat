import { KLIPY_MEDIA_ORIGIN } from "@refract-chat/sdk";

/**
 * The Content-Security-Policy the web app is served with, unless the
 * CSP_DIRECTIVES environment variable replaces it.
 *
 * What the app needs, and nothing else:
 * - scripts only from this origin. No inline scripts and no eval: the build
 *   has neither. WebAssembly (the RNNoise noise suppressor) is compiled at
 *   runtime, which 'wasm-unsafe-eval' allows without allowing eval.
 * - inline styles: React's style attributes, and the <style> a profile's
 *   custom CSS is scoped into (sanitized by the SDK's profile CSS compiler).
 * - fonts from this origin only: the Inter font ships with the frontend.
 * - images from this origin, blob:, data: and HTTPS URLs. GIF rendering only
 *   uses provider origins reported by the instance, including peers learned
 *   after the document loaded. Explicit HTTP provider hosts support development. Emoji
 *   are drawn as text, so no emoji image host is needed.
 * - media only from this origin and blob: URLs (attachments are fetched with
 *   the session, then played from a blob).
 * - connections to this origin (the API and its socket) and the voice server,
 *   and the voice servers of other instances this one federates with: calls
 *   in their channels happen there. Also the GIF media hosts, which a message's
 *   GIF is read from to time how many times it has played (InlineGif). And
 *   this page's own blob: URLs, which 'self' does not cover: "Copy image"
 *   reads the attachment back from the blob it is shown from.
 * - frames only from the activities an admin registered (default-src covers
 *   the rest: nothing but this origin).
 */
export function buildContentSecurityPolicy(
  livekitUrl?: string | null,
  activityOrigins: string[] = [],
  federatedLivekitUrls: string[] = [],
  gifOrigins: string[] = [],
): string {
  const gifHosts = [...new Set([KLIPY_MEDIA_ORIGIN, ...gifOrigins])];
  return (
    [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "worker-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self'",
      `img-src 'self' blob: data: https: ${gifHosts.join(" ")}`,
      "media-src 'self' blob:",
      [
        "connect-src 'self' blob:",
        ...gifHosts,
        ...new Set([livekitUrl, ...federatedLivekitUrls].flatMap((url) => voiceServerOrigins(url))),
      ].join(" "),
      ...(activityOrigins.length ? [["frame-src 'self'", ...activityOrigins].join(" ")] : []),
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; ") + ";"
  );
}

/**
 * The voice server's origins: its WebSocket, and https on the same host for
 * the requests the LiveKit client makes around connecting. Nothing for a
 * missing or unparseable URL, so a misconfiguration fails closed.
 */
export function voiceServerOrigins(livekitUrl?: string | null): string[] {
  if (!livekitUrl) return [];
  let url: URL;
  try {
    url = new URL(livekitUrl);
  } catch {
    return [];
  }
  const secure = url.protocol === "wss:" || url.protocol === "https:";
  if (!secure && url.protocol !== "ws:" && url.protocol !== "http:") return [];
  return secure ? [`wss://${url.host}`, `https://${url.host}`] : [`ws://${url.host}`, `http://${url.host}`];
}
