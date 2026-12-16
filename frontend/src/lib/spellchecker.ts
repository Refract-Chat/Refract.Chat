/**
 * The composer's spellchecker: a Hunspell dictionary, checked with nspell.
 *
 * The dictionaries are the SCOWL-based ones LibreOffice and Firefox use,
 * shipped as packages and bundled with the app, so they are served by the
 * instance itself - nothing typed, and no request, ever goes to a third party,
 * and it works offline and in the desktop app. Updating them is a dependency
 * bump. Each is about half a megabyte of text, loaded only when first needed,
 * and only for the language in use.
 *
 * The browser's own spellchecker is not used: a web page cannot read its
 * suggestions, so they could not appear in the composer's own right-click menu,
 * and the desktop app has no native menu to show them in at all.
 *
 * Loading, indexing and checking all happen in a worker
 * (lib/spellcheck.worker.ts), so none of it holds up typing. The page keeps
 * each word's verdict once it has one: a word seen before is underlined, or
 * not, straight away, and only new words wait for the worker.
 */

import type { ISpellcheckLanguage } from "@refract-chat/sdk";

import { MAX_CACHED_WORDS } from "./speller.ts";
import type { SpellcheckWorkerApi } from "./spellcheck.worker.ts";
import { connect, type Remote } from "./workers/rpc.ts";

export interface Speller {
  language: ISpellcheckLanguage;
  /** the verdict on a word, once one of `check` has it; undefined until then */
  known(word: string): boolean | undefined;
  /** work out the verdict on every word given that is not known yet */
  check(words: readonly string[]): Promise<void>;
  /** corrections, best first, written in the word's own case */
  suggest(word: string): Promise<string[]>;
}

// one worker for the page, made when spelling is first wanted
let worker: Remote<SpellcheckWorkerApi> | null = null;
const spellcheckWorker = () =>
  (worker ??= connect<SpellcheckWorkerApi>(
    new Worker(new URL("./spellcheck.worker.ts", import.meta.url), { type: "module", name: "spellcheck" }),
  ));

function createSpeller(language: ISpellcheckLanguage): Speller {
  const verdicts = new Map<string, boolean>();
  const suggestions = new Map<string, Promise<string[]>>();
  const remember = <T>(cache: Map<string, T>, word: string, value: T) => {
    if (cache.size >= MAX_CACHED_WORDS) cache.clear();
    cache.set(word, value);
    return value;
  };

  return {
    language,
    known: (word) => verdicts.get(word),
    async check(words) {
      const unknown = [...new Set(words.filter((word) => !verdicts.has(word)))];
      if (unknown.length === 0) return;
      const misspelt = new Set(await spellcheckWorker().check(language, unknown));
      unknown.forEach((word) => remember(verdicts, word, misspelt.has(word)));
    },
    suggest(word) {
      const known = suggestions.get(word);
      if (known) return known;
      const pending = spellcheckWorker().suggest(language, word);
      // a failure is asked again next time rather than remembered
      pending.catch(() => suggestions.delete(word));
      return remember(suggestions, word, pending);
    },
  };
}

const spellers = new Map<ISpellcheckLanguage, Promise<Speller>>();

/** The speller for a language, once the worker has its dictionary ready. */
export function loadSpeller(language: ISpellcheckLanguage): Promise<Speller> {
  let pending = spellers.get(language);
  if (!pending) {
    pending = spellcheckWorker()
      .load(language)
      .then(() => createSpeller(language));
    // a failed download (offline, or a deploy replaced the chunk) is tried again next time
    pending.catch(() => spellers.delete(language));
    spellers.set(language, pending);
  }
  return pending;
}

// ---- underlining ----

const HIGHLIGHT_NAME = "composer-misspelling";

/**
 * Whether misspellings can be underlined through the CSS Custom Highlight API,
 * which styles ranges of text without touching the composer's DOM - wrapping
 * words in elements would fight the browser over the caret on every keystroke.
 */
export function canUnderlineMisspellings(): boolean {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";
}

// every mounted composer's ranges share the one named highlight
const rangesByComposer = new Map<HTMLElement, Range[]>();

/** Underline these ranges in one composer, replacing what it had underlined before. */
export function setComposerMisspellings(composer: HTMLElement, ranges: Range[]): void {
  if (!canUnderlineMisspellings()) return;

  if (ranges.length > 0) rangesByComposer.set(composer, ranges);
  else rangesByComposer.delete(composer);

  const all = Array.from(rangesByComposer.values()).flat();
  if (all.length > 0) CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(...all));
  else CSS.highlights.delete(HIGHLIGHT_NAME);
}
