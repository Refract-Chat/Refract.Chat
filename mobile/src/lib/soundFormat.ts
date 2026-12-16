// Kept free of native imports so the rules can be checked in Node; SoundboardContext names cached clips with them.

/** how many leading bytes `soundFileExtension` reads */
export const SOUND_HEADER_BYTES = 12;

/**
 * The container a clip's first bytes declare, as the extension its file should
 * carry: the marks the instance checks at upload (backend/src/lib/audioFormat.ts).
 * Clips are served from an address without one, and iOS chooses a local file's
 * decoder by extension alone, so a clip saved without it never plays there.
 */
export function soundFileExtension(header: Uint8Array): string | null {
  if (header.length < SOUND_HEADER_BYTES) return null;
  const text = (start: number, end: number) => String.fromCharCode(...header.subarray(start, end));
  if (text(0, 4) === "RIFF" && text(8, 12) === "WAVE") return "wav";
  if (text(0, 4) === "OggS") return "ogg";
  if (header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) return "webm";
  if (text(4, 8) === "ftyp") return "m4a";
  if (text(0, 4) === "fLaC") return "flac";
  if (text(0, 4) === "ADIF") return "aac";
  if (text(0, 3) === "ID3") return "mp3";
  // both start on a frame sync; an ADTS (AAC) frame has no layer bits, an MPEG audio frame always does
  if (header[0] === 0xff && (header[1] & 0xf6) === 0xf0) return "aac";
  if (header[0] === 0xff && (header[1] & 0xe0) === 0xe0) return "mp3";
  return null;
}

/** Every extension `soundFileExtension` returns, for finding a clip already saved under one. */
export const SOUND_FILE_EXTENSIONS = ["mp3", "m4a", "wav", "aac", "flac", "ogg", "webm"];

/** Ogg (which .opus files are too) and WebM have no decoder in iOS's player. */
export function playsOnIos(extension: string): boolean {
  return extension !== "ogg" && extension !== "webm";
}
