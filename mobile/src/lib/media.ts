import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import type { IMedia } from "@refract-chat/sdk";
import { Platform, type ImageURISource } from "react-native";
import type { VideoSource, VideoThumbnail } from "expo-video";

import { diskCache, type AccountOwner } from "./diskCache";

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:/i;
// a message attachment's path on the instance, which serves it only with the session
const ATTACHMENT_PATH = /^\/api\/v1\/media\/message_attachment\/([^/?#\s]+)$/;

/** Media URLs from the api are usually paths on the instance. */
export function resolveMediaUrl(instanceUrl: string, url: string | null | undefined): string | null {
  const value = url?.trim();
  if (!value) return null;
  if (ABSOLUTE_URL.test(value)) return value;
  if (value.startsWith("//")) return `${instanceUrl.split(":")[0]}:${value}`;
  return `${instanceUrl}${value.startsWith("/") ? "" : "/"}${value}`;
}

/**
 * An image source for a public media item (avatars, banners, emoji). Requests
 * to the instance carry the session token, nothing is sent to other hosts, and
 * Android sends no headers from a source anyway: message attachments, which
 * need the session, go through `cachedAttachmentUri`.
 */
export function mediaSource(
  instanceUrl: string,
  token: string | null,
  media: Pick<IMedia, "url"> | null | undefined,
): ImageURISource | null {
  const uri = resolveMediaUrl(instanceUrl, media?.url);
  if (!uri) return null;
  if (token && uri.startsWith(`${instanceUrl}/`)) {
    return { uri, headers: { Authorization: `Bearer ${token}` } };
  }
  return { uri };
}

/**
 * Download private attachments before playback: the media API does not
 * support the byte ranges iOS needs for streaming and seeking. They are kept
 * with the account's cached data (lib/diskCache), removed when it signs out.
 */
export async function playbackUri(
  owner: AccountOwner,
  token: string | null,
  media: Pick<IMedia, "url" | "extension">,
): Promise<string | null> {
  const { instanceUrl } = owner;
  const url = resolveMediaUrl(instanceUrl, media.url);
  if (!url) return null;
  // Older projections can include the instance's full URL; they use the
  // same authenticated local cache as the current relative API path.
  const attachmentUrl = url.startsWith(`${instanceUrl}/`) ? url.slice(instanceUrl.length) : media.url;
  return cachedAttachmentUri(owner, token, { ...media, url: attachmentUrl });
}

export async function videoSource(
  owner: AccountOwner,
  token: string | null,
  media: Pick<IMedia, "url" | "extension">,
): Promise<VideoSource> {
  const uri = await playbackUri(owner, token, media);
  const source = uri ? mediaSource(owner.instanceUrl, token, { url: uri }) : null;
  // Explicitly select a progressive file instead of relying on the URL
  // extension to select the native extractor, including for external media.
  return source ? { ...source, contentType: "progressive", useCaching: false } : null;
}

// attachments fetched for an account, kept until they expire, are purged or it signs out
const attachmentCache = (owner: AccountOwner) => diskCache("attachments", owner);

/** What the player page reports: its position, or why it cannot play. */
export type PlayerMessage =
  { type: "state"; time: number; duration: number; playing: boolean } | { type: "error"; code?: number };

/**
 * A page that plays one file in a web view, written beside the cached
 * attachments so the web view may read them and nothing else. The app
 * draws the controls and drives the page's `player`.
 */
export function playerPage(owner: AccountOwner, uri: string): { page: string; readAccess: string } {
  const { folder } = attachmentCache(owner);
  folder.create({ idempotent: true, intermediates: true });
  const page = new File(folder, "player.html");
  page.write(PLAYER_HTML.replace("__SOURCE__", JSON.stringify(uri).replace(/</g, "\\u003c")));
  return { page: page.uri, readAccess: folder.uri };
}

const PLAYER_HTML = `<!doctype html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#000}video{width:100%;height:100%;object-fit:contain}</style>
</head><body><video id="v" playsinline autoplay></video><script>
const video = document.getElementById("v");
const post = (message) => window.ReactNativeWebView.postMessage(JSON.stringify(message));
const length = () => (Number.isFinite(video.duration) ? video.duration : 0);
const state = () =>
  post({ type: "state", time: video.currentTime, duration: length(), playing: !video.paused && !video.ended });
for (const name of ["loadedmetadata", "durationchange", "timeupdate", "play", "pause", "ended", "seeked"])
  video.addEventListener(name, state);
video.addEventListener("error", () => post({ type: "error", code: video.error && video.error.code }));
// Browser recordings don't store their length; seeking past the end makes the engine find it.
video.addEventListener("loadedmetadata", () => {
  if (video.duration !== Infinity) return;
  video.addEventListener("durationchange", () => (video.currentTime = 0), { once: true });
  video.currentTime = 1e101;
});
window.player = {
  play: () => video.play().catch(state),
  pause: () => video.pause(),
  seek: (seconds) => (video.currentTime = Math.max(0, Math.min(seconds, length() || seconds))),
};
video.src = __SOURCE__;
</script></body></html>`;
// attachments being fetched, so one opened in two places is fetched once
const previewDownloads = new Map<string, Promise<string>>();
const thumbnailRequests = new Map<string, Promise<string>>();
let thumbnailQueue: Promise<void> = Promise.resolve();
let previewGeneration = 0;

/**
 * A still frame of a video, as a JPEG kept with the account's cached data, so
 * later launches show it straight away without fetching or decoding the video
 * again. One is made at a time, with a short-lived, silent player, so a screen
 * of attachments never keeps a native decoder open per message.
 */
export function videoThumbnail(
  owner: AccountOwner,
  token: string | null,
  media: Pick<IMedia, "url" | "extension">,
): Promise<string> {
  // named by the end of its address, which for an attachment is its GUID
  const file = diskCache("thumbnails", owner).file(`${media.url.slice(-200)}.jpg`);
  if (file.exists) return Promise.resolve(file.uri);
  const pending = thumbnailRequests.get(file.uri);
  if (pending) return pending;
  const generation = previewGeneration;
  const ended = () => new Error("The attachment session has ended.");
  const request = thumbnailQueue.then(async () => {
    if (generation !== previewGeneration) throw ended();
    const source = await videoSource(owner, token, media);
    if (!source || generation !== previewGeneration) throw new Error("The attachment is no longer available.");
    const { createVideoPlayer } = await import("expo-video");
    const player = createVideoPlayer(null);
    try {
      player.muted = true;
      player.audioMixingMode = "mixWithOthers";
      await player.replaceAsync(source);
      const [frame] = await player.generateThumbnailsAsync(0, { maxWidth: 520, maxHeight: 390 });
      if (!frame) throw new Error("No video preview was available.");
      try {
        if (generation !== previewGeneration) throw ended();
        await saveJpeg(frame, file);
      } finally {
        frame.release();
      }
      return file.uri;
    } finally {
      player.release();
    }
  });
  thumbnailRequests.set(file.uri, request);
  thumbnailQueue = request.then(
    () => undefined,
    () => undefined,
  );
  void request
    .finally(() => {
      if (thumbnailRequests.get(file.uri) === request) thumbnailRequests.delete(file.uri);
    })
    .catch(() => undefined);
  return request;
}

/** A native picture, written to `target` as a JPEG. */
async function saveJpeg(picture: VideoThumbnail, target: File): Promise<void> {
  const context = ImageManipulator.manipulate(picture);
  try {
    const image = await context.renderAsync();
    try {
      const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
      target.parentDirectory.create({ idempotent: true, intermediates: true });
      await new File(saved.uri).move(target, { overwrite: true });
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}

/** Cached attachment bytes, named by GUID so two files named "photo.jpg" never collide. */
function previewFile(owner: AccountOwner, attachmentUrl: string, extension: string | null | undefined): File | null {
  const match = ATTACHMENT_PATH.exec(attachmentUrl.trim());
  const guid = match?.[1];
  if (!guid) return null;
  const suffix = extension ? `.${extension.replace(/^\./, "")}` : "";
  return attachmentCache(owner).file(`${guid}${suffix}`);
}

/**
 * An attachment as a local file for an image or video player. Attachments are
 * only served with the session, and Android's image loader drops the headers
 * an image source carries, so the picture is fetched into the cache and shown
 * from there (cleared at sign-out). One still on this phone waiting to be
 * sent, or hosted anywhere else, is shown where it is.
 */
export async function cachedAttachmentUri(
  owner: AccountOwner,
  token: string | null,
  media: Pick<IMedia, "url" | "extension">,
): Promise<string> {
  const url = resolveMediaUrl(owner.instanceUrl, media.url);
  if (!url) throw new Error("This attachment has no address.");
  const file = previewFile(owner, media.url, media.extension);
  if (!file) return url;

  // checked first: a file being written already exists, but isn't a picture yet
  const pending = previewDownloads.get(file.uri);
  if (pending) return pending;
  if (file.exists) return file.uri;

  file.parentDirectory.create({ idempotent: true, intermediates: true });
  const download = File.downloadFileAsync(url, file, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    idempotent: true,
  })
    .then((saved) => saved.uri)
    .catch((error: unknown) => {
      // a download cut off part way would otherwise be shown, broken, from then on
      try {
        if (file.exists) file.delete();
      } catch {
        // the failed download is the error worth reporting
      }
      throw error;
    })
    .finally(() => previewDownloads.delete(file.uri));
  previewDownloads.set(file.uri, download);
  return download;
}

/**
 * Keep a picture this phone has just uploaded where its message will look for
 * it, so the sent message shows it straight away instead of fetching it back.
 */
export async function keepUploadedPicture(
  owner: AccountOwner,
  localUri: string,
  attachmentUrl: string,
  extension: string | null,
) {
  const file = previewFile(owner, attachmentUrl, extension);
  if (!file || file.exists) return;
  file.parentDirectory.create({ idempotent: true, intermediates: true });
  await new File(localUri).copy(file);
}

/**
 * Forget the fetches and previews under way for the account signing out; its
 * files go with the rest of its cached data (`clearAccountCaches`).
 */
export function clearAttachmentPreviews() {
  // a fetch still under way belongs to that account too: the next one starts its own
  previewDownloads.clear();
  previewGeneration += 1;
  thumbnailRequests.clear();
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const VIDEO_EXTENSIONS = new Set(["webm", "mp4", "m4v", "mov"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "m4a", "aac", "wav", "ogg", "opus"]);
// iOS's own decoders have no WebM or Ogg support
const IOS_UNDECODABLE = new Set(["webm", "ogg", "opus"]);

type MediaName = Pick<IMedia, "extension" | "filename">;

function mediaExtension(media: MediaName): string {
  return (media.extension || media.filename?.split(".").pop() || "").toLowerCase().replace(/^\./, "");
}

export function isImageMedia(media: MediaName): boolean {
  return IMAGE_EXTENSIONS.has(mediaExtension(media));
}

export function isVideoMedia(media: MediaName): boolean {
  return VIDEO_EXTENSIONS.has(mediaExtension(media));
}

export function isAudioMedia(media: MediaName): boolean {
  return AUDIO_EXTENSIONS.has(mediaExtension(media));
}

/** Whether this phone's own decoder (and so `expo-video`'s thumbnails) can read the file. */
export function decodesNatively(media: MediaName): boolean {
  return Platform.OS !== "ios" || !IOS_UNDECODABLE.has(mediaExtension(media));
}

export function formatBytes(bytes: number | null): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}
