/**
 * Someone's picture as the desktop app's local control sends it
 * (website/src/docs/extend/local-control.md, `people`): a PNG 96 pixels square, their
 * picture filling it as their avatar shows it (`object-cover`), cut to the
 * shape they chose, with everything outside the shape transparent, as a data
 * URL. A client is sent the picture itself and never a link, so it never
 * fetches anything.
 *
 * Made in the page, from the same address the avatar shows. A picture is
 * public media on this user's own instance (a federated user's too: their
 * instance serves its copy), which allows the desktop app's origin, so it is
 * read with CORS and no credentials, and can be drawn and read back.
 * LocalControlRunner makes each one once (lib/localControl AvatarStills).
 */
import { AVATAR_SHAPE_PATHS, type IAvatarShape } from "@refract-chat/sdk";

export const AVATAR_STILL_SIZE = 96;
/** the protocol's limit; a 96 pixel PNG is always well within it */
export const MAX_AVATAR_STILL_LENGTH = 65536;
/** more than any profile picture the app takes, so anything larger is not one */
const MAX_PICTURE_BYTES = 16 * 1024 * 1024;

const PNG_DATA_URL = "data:image/png;base64,";

/** where a picture of this size is drawn to cover a square of `size`, centred, as `object-cover` does */
export function coverRect(width: number, height: number, size: number) {
  const scale = Math.max(size / width, size / height);
  return {
    x: (size - width * scale) / 2,
    y: (size - height * scale) / 2,
    width: width * scale,
    height: height * scale,
  };
}

/** the response's body, or null when it is larger than any picture could be */
async function readPicture(response: Response): Promise<Blob | null> {
  if (Number(response.headers.get("content-length")) > MAX_PICTURE_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_PICTURE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new Blob(chunks, { type: response.headers.get("content-type") ?? "" });
}

/**
 * The picture at `url`, cut to `shape`, as the protocol carries it; null when
 * it cannot be read or drawn. A picture that moves is given as a still: a
 * video's poster is what `url` names (lib/media getStillUrl), and an animated
 * GIF or WebP is taken at its first frame, which is all an ImageBitmap of one
 * holds.
 */
export async function makeAvatarStill(url: string, shape: IAvatarShape, signal?: AbortSignal): Promise<string | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    const response = await fetch(url, { mode: "cors", credentials: "omit", signal });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const picture = await readPicture(response);
    if (!picture || signal?.aborted) return null;
    // decoded away from the page's main thread
    bitmap = await createImageBitmap(picture);
    if (signal?.aborted || !bitmap.width || !bitmap.height) return null;

    const size = AVATAR_STILL_SIZE;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) return null;
    const cover = coverRect(bitmap.width, bitmap.height, size);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, cover.x, cover.y, cover.width, cover.height);
    // only what is inside the shape stays; the rest is transparent
    context.globalCompositeOperation = "destination-in";
    context.scale(size / 100, size / 100);
    context.fill(new Path2D(AVATAR_SHAPE_PATHS[shape] ?? AVATAR_SHAPE_PATHS.circle));
    const still = canvas.toDataURL("image/png");
    return still.startsWith(PNG_DATA_URL) && still.length <= MAX_AVATAR_STILL_LENGTH ? still : null;
  } catch {
    // unreachable, refused, not a picture, or one the browser cannot draw: the client draws its own
    return null;
  } finally {
    bitmap?.close();
  }
}
