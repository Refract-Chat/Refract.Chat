/**
 * Reject anything that is not a short, plain emoji grapheme.
 *
 * The value is echoed back to every client in the channel, so the cap matters
 * more than perfect unicode classification - a long "emoji" is either a bug or
 * someone using the reaction bar as a message field.
 */
const MAX_UNICODE_EMOJI_LENGTH = 64;
const emojiSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

export function isPlausibleUnicodeEmoji(value: unknown): value is string {
  if (typeof value !== "string") return false;

  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_UNICODE_EMOJI_LENGTH) return false;

  if (Array.from(emojiSegmenter.segment(trimmed)).length !== 1) return false;

  // Keycaps contain an ASCII digit/#/*, while flags use regional indicators
  // instead of pictographs. Both are normal choices in the emoji picker.
  if (/^[0-9#*]\uFE0F?\u20E3$/u.test(trimmed)) return true;
  if (/^\p{Regional_Indicator}{2}$/u.test(trimmed)) return true;

  if (/[\u0000-\u007F]/.test(trimmed)) return false;
  return /\p{Extended_Pictographic}/u.test(trimmed);
}
