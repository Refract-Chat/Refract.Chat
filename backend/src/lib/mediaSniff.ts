import { looksLikeAudio } from "./audioFormat";

/** The ISO media file brand (`ftyp`) a file names in its first box, or null. */
function isoBrand(buffer: Buffer): string | null {
  return buffer.length >= 12 && buffer.toString("ascii", 4, 8) === "ftyp" ? buffer.toString("ascii", 8, 12) : null;
}

/** How each extension a browser shows or plays inline begins. */
const SIGNATURES: Record<string, (buffer: Buffer) => boolean> = {
  png: (buffer) => buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: (buffer) => buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
  jpeg: (buffer) => buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
  gif: (buffer) => ["GIF87a", "GIF89a"].includes(buffer.toString("ascii", 0, 6)),
  webp: (buffer) => buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP",
  avif: (buffer) => ["avif", "avis"].includes(isoBrand(buffer) ?? ""),
  mp4: (buffer) => {
    const brand = isoBrand(buffer);
    return !!brand && !["avif", "avis", "heic", "heix", "mif1"].includes(brand);
  },
  webm: (buffer) => looksLikeAudio(buffer, "webm"),
  mp3: (buffer) => looksLikeAudio(buffer, "mp3"),
  wav: (buffer) => looksLikeAudio(buffer, "wav"),
  ogg: (buffer) => looksLikeAudio(buffer, "ogg"),
};

/**
 * Whether a file another instance sent begins the way its extension says,
 * before we keep it and serve it. Only formats that are shown or played
 * inline are checked: anything else is only ever served as a download.
 * True for an extension with nothing to check.
 */
export function matchesExtension(buffer: Buffer, extension: string): boolean {
  const signature = SIGNATURES[extension.toLowerCase()];
  return !signature || (buffer.length >= 12 && signature(buffer));
}

/** Whether an extension is one browsers show or play inline, and so is checked. */
export function isInlineExtension(extension: string): boolean {
  return extension.toLowerCase() in SIGNATURES;
}
