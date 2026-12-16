// the part of nspell (lib/spellchecker.ts) the composer uses. @types/nspell is
// not used because it pulls Node's globals into this browser project
declare module "nspell" {
  interface NSpell {
    correct(word: string): boolean;
    suggest(word: string): string[];
  }

  export default function nspell(aff: string, dic?: string): NSpell;
}
