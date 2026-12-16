/**
 * The spellchecker's worker: it downloads a dictionary, indexes it with
 * nspell, and answers checks and suggestions, all off the page's thread.
 * Indexing half a megabyte of Hunspell text, and nspell's suggestions, each
 * take long enough to drop frames while someone types. See lib/spellchecker.ts
 * for the page's side.
 */

import type { ISpellcheckLanguage } from "@refract-chat/sdk";

import { createSpeller, type SyncSpeller } from "./speller.ts";
import { expose } from "./workers/rpc.ts";

// imported by path: the packages only export a Node loader that reads these files
const DICTIONARIES: Record<ISpellcheckLanguage, () => Promise<[{ default: string }, { default: string }]>> = {
  "en-US": () =>
    Promise.all([
      import("../../node_modules/dictionary-en/index.aff?raw"),
      import("../../node_modules/dictionary-en/index.dic?raw"),
    ]),
  "en-GB": () =>
    Promise.all([
      import("../../node_modules/dictionary-en-gb/index.aff?raw"),
      import("../../node_modules/dictionary-en-gb/index.dic?raw"),
    ]),
  "en-AU": () =>
    Promise.all([
      import("../../node_modules/dictionary-en-au/index.aff?raw"),
      import("../../node_modules/dictionary-en-au/index.dic?raw"),
    ]),
  "en-CA": () =>
    Promise.all([
      import("../../node_modules/dictionary-en-ca/index.aff?raw"),
      import("../../node_modules/dictionary-en-ca/index.dic?raw"),
    ]),
};

const spellers = new Map<ISpellcheckLanguage, Promise<SyncSpeller>>();

function speller(language: ISpellcheckLanguage): Promise<SyncSpeller> {
  let pending = spellers.get(language);
  if (!pending) {
    pending = Promise.all([import("nspell"), DICTIONARIES[language]()]).then(([{ default: nspell }, [aff, dic]]) =>
      createSpeller(language, nspell(aff.default, dic.default)),
    );
    // a failed download (offline, or a deploy replaced the chunk) is tried again next time
    pending.catch(() => spellers.delete(language));
    spellers.set(language, pending);
  }
  return pending;
}

const api = {
  /** download and index a language's dictionary, so the first check is quick */
  async load(language: ISpellcheckLanguage): Promise<void> {
    await speller(language);
  },
  /** the words among these that are misspelt */
  async check(language: ISpellcheckLanguage, words: string[]): Promise<string[]> {
    const loaded = await speller(language);
    return words.filter((word) => loaded.isMisspelt(word));
  },
  /** corrections for one word, best first */
  async suggest(language: ISpellcheckLanguage, word: string): Promise<string[]> {
    return (await speller(language)).suggest(word);
  },
};

export type SpellcheckWorkerApi = typeof api;

expose(api);
