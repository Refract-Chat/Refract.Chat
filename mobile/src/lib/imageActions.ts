import * as Clipboard from "expo-clipboard";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

/**
 * What can be done with a picture someone sent, from the full-screen viewer:
 * share it through the system's sheet, copy it, or save it to this phone's
 * photos.
 *
 * The viewer shows a picture from this phone's cache, named by its id (see
 * `cachedAttachmentUri`). Each action works on a copy under the name it was
 * sent with, so that is the name the photo library, or whoever it is shared
 * with, sees. The copies are kept with the other fetched attachments, which
 * are removed when the account signs out.
 */

/** A picture as the viewer holds it: where it is, and what it was called when sent. */
export interface ViewedImage {
  uri: string;
  /** sent with the request when the picture is not on this phone yet */
  headers?: Record<string, string>;
  filename?: string | null;
}

/** This build of the app has no way to reach the photo library; the share sheet still can. */
export class SaveUnavailable extends Error {}

const MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  avif: "image/avif",
  bmp: "image/bmp",
};

const extensionOf = (name: string) => /\.([a-z0-9]{1,5})$/i.exec(name.split(/[?#]/)[0])?.[1].toLowerCase() ?? null;

/**
 * The name the picture is shared and saved under: the one it was sent with,
 * made safe for a file system, with the picture's own extension when the name
 * has none of its own.
 */
export function imageFilename(image: Pick<ViewedImage, "uri" | "filename">): string {
  const sent = (image.filename ?? "").replace(/[^\w.\- ]+/g, "_").replace(/^[. ]+/, "");
  const extension = extensionOf(sent) ?? extensionOf(image.uri) ?? "jpg";
  const stem = sent.replace(/\.[a-z0-9]{1,5}$/i, "").trim() || "image";
  return `${stem.slice(0, 80)}.${extension}`;
}

export function imageMimeType(filename: string): string {
  return MIME_TYPES[extensionOf(filename) ?? ""] ?? "image/jpeg";
}

const sharedFolder = () => new Directory(Paths.cache, "attachments", "images");

/** The picture as a file on this phone under its own name, fetched first if it is somewhere else. */
async function localCopy(image: ViewedImage): Promise<File> {
  const folder = sharedFolder();
  folder.create({ idempotent: true, intermediates: true });
  const target = new File(folder, imageFilename(image));
  if (/^(file|content):/i.test(image.uri)) {
    if (target.exists) target.delete();
    await new File(image.uri).copy(target);
    return target;
  }
  return File.downloadFileAsync(image.uri, target, { headers: image.headers, idempotent: true });
}

/** Hand the picture to the system share sheet: another app, a contact, or the phone's files. */
export async function shareImage(image: ViewedImage): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing isn't available on this device.");
  const file = await localCopy(image);
  const mimeType = imageMimeType(file.name);
  await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: file.name });
}

/** Put the picture itself on the clipboard, to paste into another app or back into a message. */
export async function copyImage(image: ViewedImage): Promise<void> {
  const file = await localCopy(image);
  await Clipboard.setImageAsync(await file.base64());
}

/**
 * Save the picture to this phone's photos. Only permission to add is asked
 * for: the app never reads the photo library this way.
 *
 * The photo library is a native part of the app, loaded only when asked for,
 * so a build from before it was added says so (`SaveUnavailable`) rather than
 * failing to start.
 */
export async function saveImage(image: ViewedImage): Promise<void> {
  let library: typeof import("expo-media-library");
  try {
    library = await import("expo-media-library");
  } catch {
    throw new SaveUnavailable("This version of the app can't save pictures yet. Update it, or use Share instead.");
  }
  const permission = await library.requestPermissionsAsync(true);
  if (!permission.granted) {
    throw new Error("Allow Refract.Chat to add to your photos in your device settings to save pictures.");
  }
  const file = await localCopy(image);
  await library.Asset.create(file.uri);
}
