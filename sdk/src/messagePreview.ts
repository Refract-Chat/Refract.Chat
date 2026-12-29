import { LITERAL_PATTERN_SOURCE } from "./codeLanguages.js";
import { parseMentions, type MessageMention } from "./mentions.js";
import { replaceGifTokens } from "./gifs.js";
import { replaceEmojiTokens } from "./emojis.js";

// code, which keeps its characters literally, and the spoiler mark. escapes are
// consumed in pairs, inside a spoiler as outside, as the message parser reads them
const SPOILER_PATTERN = new RegExp(LITERAL_PATTERN_SOURCE + /|\|\|((?:\\[\s\S]|[^\\])+?)\|\|/.source, "g");

/**
 * Plain-text previews (notifications, toasts) with each spoiler replaced, so
 * they never show what the sender chose to hide.
 */
export function maskSpoilers(text: string, mask = "[spoiler]"): string {
  return text.replace(SPOILER_PATTERN, (match, hidden: string | undefined) => (hidden === undefined ? match : mask));
}

export interface IMessagePreviewOptions {
  /** The text that stands in for a mention token; `@user-12` style placeholders when absent. */
  mentionLabel?: (mention: MessageMention) => string;
  /** Cut longer previews short, ending in an ellipsis. */
  maxLength?: number;
  /** Fold line breaks and runs of spaces into single spaces, for one-line lists. */
  singleLine?: boolean;
}

const defaultMentionLabel = (mention: MessageMention): string =>
  mention.type === "everyone" || mention.type === "channel" ? `@${mention.type}` : `@${mention.type}-${mention.id}`;

/**
 * A message's text as a notification or list preview: mentions as names, GIFs
 * as a word and spoilers masked. Empty when the message has no text, so the
 * caller can describe its attachments instead.
 *
 * Shared by every client and the backend's push notifications, which must all
 * keep spoilers out of places that show text without the message around it.
 */
export function messagePreviewText(content: string | null | undefined, options: IMessagePreviewOptions = {}): string {
  const label = options.mentionLabel ?? defaultMentionLabel;
  let text = content ?? "";
  for (const mention of parseMentions(text).reverse()) {
    text = text.slice(0, mention.start) + label(mention) + text.slice(mention.end);
  }
  text = maskSpoilers(replaceEmojiTokens(replaceGifTokens(text)));
  text = options.singleLine ? text.replace(/\s+/g, " ").trim() : text.trim();
  // by code point, so an emoji is never cut in half
  const characters = Array.from(text);
  if (options.maxLength && characters.length > options.maxLength) {
    text = `${characters
      .slice(0, Math.max(0, options.maxLength - 1))
      .join("")
      .trimEnd()}…`;
  }
  return text;
}
