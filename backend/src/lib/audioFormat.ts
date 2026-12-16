/**
 * Whether a buffer starts the way its claimed audio format does.
 *
 * Soundboard clips are served publicly and decoded by every client in a call,
 * so a renamed file (an image or a script saved as .mp3) is turned away at
 * upload rather than left for browsers to choke on.
 */
export function looksLikeAudio(buffer: Buffer, extension: string): boolean {
  if (buffer.length < 12) return false;
  switch (extension) {
    case "wav":
      return buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WAVE";
    case "opus":
    case "ogg":
      return buffer.toString("ascii", 0, 4) === "OggS";
    case "webm":
      return buffer.readUInt32BE(0) === 0x1a45dfa3;
    case "m4a": {
      // ISO base media file: the first box declares the container type.
      const boxSize = buffer.readUInt32BE(0);
      return boxSize >= 16 && boxSize <= buffer.length && buffer.toString("ascii", 4, 8) === "ftyp";
    }
    case "aac":
      // ADTS sync word and zero layer bits, or an ADIF stream header.
      return buffer.toString("ascii", 0, 4) === "ADIF" || (buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0);
    case "flac":
      return buffer.toString("ascii", 0, 4) === "fLaC";
    case "mp3":
      // an ID3 tag first, or straight into an MPEG audio frame (11 sync bits)
      return buffer.toString("ascii", 0, 3) === "ID3" || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
    default:
      return false;
  }
}
