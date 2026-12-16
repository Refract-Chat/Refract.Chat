/**
 * What an emoji picker shows: the standard set and the instance's custom
 * packs as sections, in the order the user chose, and one merged list while
 * searching. The web and mobile pickers both draw from this, and read the same
 * synced preferences (`disabledEmojiPacks`, `emojiPackOrder`,
 * `emojiPackExpanded`), so they agree on what can be picked and where.
 */

import type { ICustomEmoji, IEmojiPack } from "./types/api.base.js";
import { STANDARD_EMOJI_PACK_ID } from "./types/const.js";

/** One section of the emoji picker: the standard set (no pack) or a custom pack. */
export type EmojiSection = { id: string; pack: IEmojiPack | null };

/** A standard emoji with the words it can be searched by. */
export interface StandardEmoji {
  char: string;
  name: string;
  /** every name and keyword, lowercased, for matching */
  keywords: string[];
}

/** emoji-picker-react's `dist/data/emojis.json`, which each client loads itself. */
export interface StandardEmojiData {
  emojis: Record<string, { n: string[]; u: string }[]>;
}

export type EmojiSearchResult = { kind: "standard"; emoji: StandardEmoji } | { kind: "custom"; emoji: ICustomEmoji };

/** Short searches like "a" match most of the standard set; there's no point listing it all. */
export const MAX_STANDARD_EMOJI_RESULTS = 200;

export function standardEmojiFromData(data: StandardEmojiData): StandardEmoji[] {
  return Object.values(data.emojis)
    .flat()
    .map((entry) => ({
      char: String.fromCodePoint(...entry.u.split("-").map((hex) => parseInt(hex, 16))),
      // the full name is last; the rest are keywords
      name: entry.n[entry.n.length - 1],
      keywords: entry.n.map((n) => n.toLowerCase()),
    }));
}

/**
 * The packs the user has left switched on. Absence means enabled, so a newly
 * imported pack is there for everyone without opting in. Switching a pack off
 * only hides it from the picker: its emoji still show in messages.
 */
export function enabledEmojiPacks(packs: IEmojiPack[], disabled: readonly string[] | undefined): IEmojiPack[] {
  if (!disabled?.length) return packs;
  const off = new Set(disabled);
  return packs.filter((pack) => !off.has(pack.slug));
}

/**
 * The picker's sections in the user's saved order.
 *
 * Ids in `order` take their saved places. Anything it does not list - every
 * section when nothing is saved, or a pack added since - follows in the
 * default order: standard first, then packs as the instance lists them. Saved
 * ids for packs that no longer exist are simply skipped.
 */
export function orderEmojiSections(packs: IEmojiPack[], order: readonly string[] | undefined): EmojiSection[] {
  const sections: EmojiSection[] = [
    { id: STANDARD_EMOJI_PACK_ID, pack: null },
    ...packs.map((pack) => ({ id: pack.slug, pack })),
  ];
  if (!order?.length) return sections;

  const rank = new Map(order.map((id, index) => [id, index]));
  return sections
    .map((section, index) => ({ section, key: rank.get(section.id) ?? order.length + index }))
    .sort((a, b) => a.key - b.key)
    .map(({ section }) => section);
}

/**
 * Whether a picker section is open: the user's own choice when they have made
 * one, otherwise standard open and packs closed.
 */
export function isEmojiSectionOpen(id: string, expanded: Readonly<Record<string, boolean>> | undefined): boolean {
  // own keys only, so a pack slugged "constructor" is not read off the prototype
  return expanded && Object.hasOwn(expanded, id) ? expanded[id] : id === STANDARD_EMOJI_PACK_ID;
}

/**
 * Everything matching `query` across the sections, in section order: standard
 * emoji by any of their words, custom emoji by name. Nothing for an empty query.
 */
export function searchEmoji(sections: EmojiSection[], standard: StandardEmoji[], query: string): EmojiSearchResult[] {
  const term = query.trim().toLowerCase();
  if (!term) return [];

  return sections.flatMap((section): EmojiSearchResult[] =>
    section.pack
      ? section.pack.emojis
          .filter((emoji) => emoji.name.toLowerCase().includes(term))
          .map((emoji) => ({ kind: "custom", emoji }))
      : standard
          .filter((emoji) => emoji.keywords.some((keyword) => keyword.includes(term)))
          .slice(0, MAX_STANDARD_EMOJI_RESULTS)
          .map((emoji) => ({ kind: "standard", emoji })),
  );
}
