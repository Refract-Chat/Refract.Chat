import * as Clipboard from "expo-clipboard";
import { Directory, File, Paths } from "expo-file-system";

import type { PickedFile } from "./attachments";

export type ClipboardContent = { type: "text"; text: string } | { type: "image"; data: string };
export type TextSelection = { start: number; end: number };

/**
 * Only called after the user chooses Paste. iOS 16+ uses ClipboardPasteButton
 * instead, so the system can grant access as part of the user's tap.
 */
export async function readClipboard(includeImages: boolean): Promise<ClipboardContent | null> {
  let imageError: unknown;
  if (includeImages) {
    try {
      const image = await Clipboard.getImageAsync({ format: "png" });
      if (image) return { type: "image", data: image.data };
    } catch (caught) {
      // Some clipboard providers expose text but cannot supply image bytes.
      imageError = caught;
    }
  }
  const text = await Clipboard.getStringAsync();
  if (text) return { type: "text", text };
  if (imageError) throw imageError;
  return null;
}

/** Replace the selected text, keeping the cursor just after the pasted text. */
export function insertClipboardText(value: string, selection: TextSelection, pasted: string) {
  const start = Math.max(0, Math.min(selection.start, selection.end, value.length));
  const end = Math.max(start, Math.min(Math.max(selection.start, selection.end), value.length));
  const cursor = start + pasted.length;
  return {
    text: value.slice(0, start) + pasted + value.slice(end),
    selection: { start: cursor, end: cursor },
  };
}

let imageSequence = 0;

/** Put clipboard bytes through the same file upload and preview path as photos. */
export function clipboardImageFile(data: string): PickedFile {
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(data);
  if (!match) throw new Error("The clipboard image couldn't be read. Try copying it again.");
  const mimeType = match[1];
  const extension = mimeType === "image/jpeg" ? "jpg" : "png";
  const name = `pasted-${Date.now()}-${imageSequence++}.${extension}`;
  // The existing attachment cleanup removes this folder when signing out.
  const folder = new Directory(Paths.cache, "attachments", "pasted");
  folder.create({ idempotent: true, intermediates: true });
  const file = new File(folder, name);
  file.writeSync(match[2], { encoding: "base64" });
  return { uri: file.uri, name, mimeType, isImage: true };
}
