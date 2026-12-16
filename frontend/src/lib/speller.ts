import type { ISpellcheckLanguage } from "@refract-chat/sdk";

import { CHAT_WORDS, matchCase, rankSuggestions } from "./spelling.ts";

/**
 * Spelling over one nspell dictionary, synchronously. It runs inside the
 * spellcheck worker (lib/spellcheck.worker.ts), where indexing the dictionary
 * and working out suggestions cannot hold up the page; tests build one from
 * the dictionary files directly.
 */

/** How many corrections the right-click menu offers for one word. */
export const MAX_SUGGESTIONS = 5;

// answers are kept per word; chat reuses a small vocabulary, so this is plenty
export const MAX_CACHED_WORDS = 5000;

export interface SyncSpeller {
  language: ISpellcheckLanguage;
  isMisspelt(word: string): boolean;
  /** corrections, best first, written in the word's own case */
  suggest(word: string): string[];
}

type Nspell = { correct(word: string): boolean; suggest(word: string): string[] };

export function createSpeller(language: ISpellcheckLanguage, dictionary: Nspell): SyncSpeller {
  const verdicts = new Map<string, boolean>();
  const suggestions = new Map<string, string[]>();
  const remember = <T>(cache: Map<string, T>, word: string, value: T) => {
    if (cache.size >= MAX_CACHED_WORDS) cache.clear();
    cache.set(word, value);
    return value;
  };
  // the dictionaries spell "don't" with a straight apostrophe; phones type a curly one
  const normalise = (word: string) => word.replace(/’/g, "'");

  return {
    language,
    isMisspelt(word) {
      const known = verdicts.get(word);
      if (known !== undefined) return known;
      const normal = normalise(word);
      return remember(verdicts, word, !CHAT_WORDS.has(normal.toLowerCase()) && !dictionary.correct(normal));
    },
    suggest(word) {
      const known = suggestions.get(word);
      if (known) return known;
      const ranked = rankSuggestions(word, dictionary.suggest(normalise(word)));
      const unique = new Set(ranked.map((suggestion) => matchCase(suggestion, word)));
      unique.delete(word);
      return remember(suggestions, word, Array.from(unique).slice(0, MAX_SUGGESTIONS));
    },
  };
}
