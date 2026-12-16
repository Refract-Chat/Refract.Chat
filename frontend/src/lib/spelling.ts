/**
 * Which words in a draft are spellchecked, and in which English.
 *
 * Kept free of the dictionary itself so it can be tested without a browser:
 * `spellchecker.ts` loads a Hunspell dictionary and asks it about the words
 * found here.
 *
 * Only English-shaped words are checked - plain Latin letters, with inner
 * apostrophes and hyphens. Anything else is left alone rather than guessed at:
 * code, links, mentions, GIFs and `:emoji:` tokens, words in other scripts or
 * with accents, acronyms in capitals, mixed-case names like iPhone, and
 * anything holding digits, underscores or dots, which are usernames, file
 * names and the like far more often than they are typos.
 */

import {
  CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE,
  parseGifs,
  parseMentions,
  SPELLCHECK_LANGUAGES,
  type ISpellcheckLanguage,
} from "@refract-chat/sdk";

import { parseLinks } from "./messageMarkdown.ts";

export interface CheckableWord {
  /** the word as written, apostrophes and all */
  word: string;
  start: number;
  end: number;
}

export const SPELLCHECK_LANGUAGE_LABELS: Record<ISpellcheckLanguage, string> = {
  "en-US": "English (US)",
  "en-GB": "English (UK)",
  "en-AU": "English (Australia)",
  "en-CA": "English (Canada)",
};

/**
 * Chat shorthand that every dictionary lacks but nobody means as a typo.
 *
 * Not a user dictionary - there is no way to add words - just the few
 * abbreviations that would otherwise be underlined in almost every message.
 */
export const CHAT_WORDS: ReadonlySet<string> = new Set([
  "afk",
  "brb",
  "btw",
  "dm",
  "dms",
  "fyi",
  "gg",
  "idk",
  "imo",
  "imho",
  "irl",
  "lmao",
  "lol",
  "ngl",
  "np",
  "ok",
  "omg",
  "pls",
  "plz",
  "tbh",
  "thx",
  "ty",
]);

export function isSpellcheckLanguage(value: unknown): value is ISpellcheckLanguage {
  return (SPELLCHECK_LANGUAGES as readonly unknown[]).includes(value);
}

// English regions without a dictionary of their own, by the nearest that has one
const REGION_DICTIONARIES: Record<string, ISpellcheckLanguage> = {
  us: "en-US",
  gb: "en-GB",
  uk: "en-GB",
  au: "en-AU",
  nz: "en-AU",
  ca: "en-CA",
};

/**
 * The dictionary to use: the user's own choice, otherwise the first English
 * among the browser's languages. Other English regions spell as British
 * English does; a bare "en", or no English at all, falls back to US English.
 */
export function resolveSpellcheckLanguage(
  chosen: string | undefined,
  browserLanguages: readonly string[],
): ISpellcheckLanguage {
  if (isSpellcheckLanguage(chosen)) return chosen;

  for (const tag of browserLanguages) {
    const [language, ...subtags] = tag.toLowerCase().split(/[-_]/);
    if (language !== "en") continue;
    // the region is the two-letter subtag, after any script such as en-Latn-AU
    const region = subtags.find((subtag) => /^[a-z]{2}$/.test(subtag));
    if (!region) continue;
    return REGION_DICTIONARIES[region] ?? "en-GB";
  }
  return "en-US";
}

// the parts of a message that are never prose: fenced and inline code, and
// `:emoji:` tokens. links, mentions and GIFs are found by their own parsers
const NOT_PROSE_PATTERN = new RegExp(/```[\s\S]*?```|`[^`\n]*`/.source + "|" + CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE, "g");

// what may wrap a word without being part of it: markdown marks, brackets,
// quotes and sentence punctuation - anything but letters and digits, so "gr8"
// and "café" keep the characters that make them something to skip
const LEADING_PUNCTUATION = /^[^\p{L}\p{N}]*/u;
const EDGE_PUNCTUATION = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const ENGLISH_WORD = /^[A-Za-z]+(?:['’][A-Za-z]+)*$/;

/** Where the words worth checking are in `text`, in order. */
export function findCheckableWords(text: string): CheckableWord[] {
  // blank out everything that is not prose, keeping every offset where it was
  const skipped = [
    ...Array.from(text.matchAll(NOT_PROSE_PATTERN), (match) => ({
      start: match.index!,
      end: match.index! + match[0].length,
    })),
    ...parseLinks(text),
    ...parseMentions(text),
    ...parseGifs(text),
  ];
  let prose = text;
  for (const { start, end } of skipped) {
    prose = prose.slice(0, start) + " ".repeat(end - start) + prose.slice(end);
  }

  const words: CheckableWord[] = [];
  for (const chunk of prose.matchAll(/\S+/g)) {
    const leading = LEADING_PUNCTUATION.exec(chunk[0])![0].length;
    const core = chunk[0].replace(EDGE_PUNCTUATION, "");
    // digits, dots, slashes, underscores, accents or other scripts inside:
    // not an English word, so not ours to correct
    if (!/^[A-Za-z'’-]+$/.test(core)) continue;

    let offset = chunk.index! + leading;
    for (const part of core.split("-")) {
      const start = offset;
      offset += part.length + 1;
      if (part.length < 2 || !ENGLISH_WORD.test(part)) continue;
      // acronyms, and names with capitals inside such as iPhone or YouTube
      if (part === part.toUpperCase() || /[A-Z]/.test(part.slice(1))) continue;
      words.push({ word: part, start, end: start + part.length });
    }
  }
  return words;
}

/** Edits between two words, a swap of neighbouring letters counting as one (optimal string alignment). */
function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
      }
    }
  }
  return rows[a.length][b.length];
}

/**
 * The dictionary's corrections, most likely first.
 *
 * Hunspell offers good candidates in a poor order - "ten" and "eh" before
 * "the" for "teh". Typos are mostly a missing apostrophe or doubled letter,
 * then one slip of a key: so those come first, then the fewest edits, then
 * the same letters swapped, matching case and the same first letter. Ties keep
 * the dictionary's own order.
 */
export function rankSuggestions(word: string, suggestions: readonly string[]): string[] {
  const plain = (text: string) => text.toLowerCase().replace(/['’\s-]/g, "");
  const undoubled = (text: string) => text.replace(/(.)\1+/g, "$1");
  const letters = (text: string) => Array.from(text).sort().join("");
  const typed = plain(word);
  const lowercase = word === word.toLowerCase();

  const score = (candidate: string) => {
    const written = plain(candidate);
    return [
      written === typed || undoubled(written) === undoubled(typed) ? 0 : 1,
      editDistance(typed, written),
      letters(written) === letters(typed) ? 0 : 1,
      lowercase && candidate !== candidate.toLowerCase() ? 1 : 0,
      written[0] === typed[0] ? 0 : 1,
    ];
  };

  return suggestions
    .map((candidate, index) => ({ candidate, key: [...score(candidate), index] }))
    .sort((a, b) => {
      const difference = a.key.findIndex((value, at) => value !== b.key[at]);
      return difference === -1 ? 0 : a.key[difference] - b.key[difference];
    })
    .map(({ candidate }) => candidate);
}

/** A suggestion written the way the word it replaces was: "Teh" becomes "The", not "the". */
export function matchCase(suggestion: string, original: string): string {
  const first = original.charAt(0);
  if (first !== first.toUpperCase() || first === first.toLowerCase()) return suggestion;
  return suggestion.charAt(0).toUpperCase() + suggestion.slice(1);
}
