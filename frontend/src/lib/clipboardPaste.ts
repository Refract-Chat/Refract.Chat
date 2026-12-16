import { filesFromClipboardItems } from "./attachments.ts";

type ClipboardReader = Partial<Pick<Clipboard, "read" | "readText">>;

/**
 * Called directly by a paste gesture. Reading images can be unavailable even
 * when text access works, so a failed rich read must still allow a text paste.
 */
export async function readClipboardForPaste(
  clipboard: ClipboardReader | undefined,
  includeImages: boolean,
): Promise<{ files: File[]; text: string }> {
  if (!clipboard) throw new Error("Clipboard access is unavailable.");

  if (includeImages && clipboard.read) {
    try {
      const items = await clipboard.read();
      try {
        const files = await filesFromClipboardItems(items);
        if (files.length > 0) return { files, text: "" };
      } catch {
        // An unreadable image representation can still carry usable plain text.
      }
      const textItems = items.filter((item) => item.types.includes("text/plain"));
      if (textItems.length > 0) {
        const texts = await Promise.all(textItems.map(async (item) => (await item.getType("text/plain")).text()));
        return { files: [], text: texts.join("\n") };
      }
    } catch {
      // Try the narrower text API before directing the user to system Paste.
    }
  }
  if (!clipboard.readText) throw new Error("Text clipboard access is unavailable.");
  return { files: [], text: await clipboard.readText() };
}
