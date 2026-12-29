import { LITERAL_PATTERN_SOURCE } from "./codeLanguages.js";
import { isGuidOfType } from "./guid.js";
import { CUSTOM_EMOJI_NAME_PATTERN, CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE } from "./types/const.js";
import { EMOJI_IMAGE_EXTENSIONS, MAX_STATUS_EMOJI_LENGTH } from "./types/limits.js";
import type { IMedia } from "./types/api.base.js";

/** An inline emoji names its immutable file, never an instance-local numeric id or shortcode alone. */
export interface MessageEmoji {
  name: string;
  mediaGuid: string | null;
  extension: string | null;
  token: string;
  start: number;
  end: number;
}

const LITERAL = `\\\\<[^>\\n]*>|${LITERAL_PATTERN_SOURCE}`;
const PORTABLE = "<emoji:([^:<>\\s]+):(?:(media:[^<>\\s]+):([a-z]+)|unavailable)>";

export function emojiToken(emoji: Pick<MessageEmoji, "name" | "mediaGuid" | "extension">): string {
  if (CUSTOM_EMOJI_NAME_PATTERN.test(emoji.name) && emoji.mediaGuid === null && emoji.extension === null)
    return `<emoji:${emoji.name}:unavailable>`;
  if (
    !CUSTOM_EMOJI_NAME_PATTERN.test(emoji.name) ||
    !isGuidOfType(emoji.mediaGuid, "media") ||
    !emoji.extension ||
    !EMOJI_IMAGE_EXTENSIONS.includes(emoji.extension)
  ) {
    throw new Error("Invalid portable emoji");
  }
  return `<emoji:${emoji.name}:${emoji.mediaGuid}:${emoji.extension}>`;
}

/** Code, escapes, and URLs retain their literal spelling. */
export function parseEmojis(content: string): MessageEmoji[] {
  const pattern = new RegExp(`${LITERAL}|https?://[^\\s<>]+|${PORTABLE}`, "g");
  return [...content.matchAll(pattern)].flatMap((match) => {
    if (!match[1]) return [];
    const emoji = { name: match[1], mediaGuid: match[2] ?? null, extension: match[3] ?? null };
    try {
      emojiToken(emoji);
      return [{ ...emoji, token: match[0], start: match.index!, end: match.index! + match[0].length }];
    } catch {
      return [];
    }
  });
}

/** The custom emoji a status holds, or null when it is a standard one. */
export function parseStatusEmoji(value: string): MessageEmoji | null {
  const [emoji] = parseEmojis(value);
  return emoji?.token === value ? emoji : null;
}

/** A status takes one standard emoji, or one custom emoji as its token. */
export function isStatusEmoji(value: unknown): value is string {
  return typeof value === "string" && (value.length <= MAX_STATUS_EMOJI_LENGTH || parseStatusEmoji(value) !== null);
}

/** Local shortcodes eligible for qualification, excluding tokens already qualified. */
export function parseEmojiShortcodes(content: string): { name: string; start: number; end: number }[] {
  const pattern = new RegExp(`${LITERAL}|https?://[^\\s<>]+|<[^>\\n]*>|${CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE}`, "g");
  return [...content.matchAll(pattern)].flatMap((match) =>
    match[1] ? [{ name: match[1], start: match.index!, end: match.index! + match[0].length }] : [],
  );
}

/** Clients fetch from their own instance, which verifies and caches the source's bytes. */
export function emojiMedia(emoji: Pick<MessageEmoji, "mediaGuid" | "extension">): IMedia | null {
  if (!emoji.mediaGuid || !emoji.extension) return null;
  return {
    guid: emoji.mediaGuid,
    url: `/api/v1/media/custom_emoji/${encodeURIComponent(emoji.mediaGuid)}`,
    filename: null,
    extension: emoji.extension,
    size: null,
    createdAt: null,
  };
}

export function replaceEmojiTokens(content: string): string {
  for (const emoji of parseEmojis(content).reverse()) {
    content = content.slice(0, emoji.start) + `:${emoji.name}:` + content.slice(emoji.end);
  }
  return content;
}
