import { ICustomEmoji, IEmojiPack } from "@refract-chat/sdk";

/** how many suggestions to offer before it stops being a shortcut */
export const MAX_EMOJI_SUGGESTIONS = 8;

/** a partial `:name` typed at the caret, and where it sits in the text */
export type EmojiQuery = {
  /** what follows the colon, lowercased */
  term: string;
  /** index of the opening colon */
  start: number;
  /** index just past the caret */
  end: number;
};

/**
 * Find the `:term` the caret is currently inside, if any.
 *
 * Deliberately strict about what opens a query: the colon has to start a word,
 * so a time like `10:30` or a url like `http://x` never opens the picker. A
 * closing colon ends it, so `:pepe-dab:` is finished rather than still being
 * typed.
 */
export function findEmojiQuery(text: string, caret: number): EmojiQuery | null {
  if (caret < 0 || caret > text.length) return null;

  const before = text.slice(0, caret);
  const colon = before.lastIndexOf(":");
  if (colon === -1) return null;

  // the colon must begin a word
  const preceding = colon > 0 ? before[colon - 1] : "";
  if (preceding && !/\s/.test(preceding)) return null;

  const term = before.slice(colon + 1);

  // a completed `:name:` is not a query, and neither is one containing spaces
  if (term.includes(":") || /\s/.test(term)) return null;

  // require at least one character so a lone ":" does not list everything
  if (term.length === 0) return null;
  if (!/^[a-zA-Z0-9_-]+$/.test(term)) return null;

  return { term: term.toLowerCase(), start: colon, end: caret };
}

export type EmojiSuggestion = {
  emoji: ICustomEmoji;
  packName: string;
};

/**
 * Rank emoji for a partial name.
 *
 * Prefix matches come first, then anything containing the term, so typing
 * `:pe` offers `pepe` before `crazy-pepe`.
 */
export function rankEmojiSuggestions(packs: IEmojiPack[], term: string): EmojiSuggestion[] {
  if (term.length === 0) return [];

  const prefix: EmojiSuggestion[] = [];
  const contains: EmojiSuggestion[] = [];

  for (const pack of packs) {
    for (const emoji of pack.emojis) {
      const name = emoji.name.toLowerCase();

      if (name.startsWith(term)) {
        prefix.push({ emoji, packName: pack.name });
      } else if (name.includes(term)) {
        contains.push({ emoji, packName: pack.name });
      }
    }
  }

  const byName = (a: EmojiSuggestion, b: EmojiSuggestion) => a.emoji.name.localeCompare(b.emoji.name);
  prefix.sort(byName);
  contains.sort(byName);

  return [...prefix, ...contains].slice(0, MAX_EMOJI_SUGGESTIONS);
}

/** Replace the query with the completed `:name:`, and say where the caret goes. */
export function applyEmojiSuggestion(
  text: string,
  query: EmojiQuery,
  emojiName: string,
): { text: string; caret: number } {
  const token = `:${emojiName}: `;
  const next = text.slice(0, query.start) + token + text.slice(query.end);

  return { text: next, caret: query.start + token.length };
}
