/**
 * The tally behind quick reactions: how often the user has used each emoji.
 *
 * Reacting with an emoji counts, and so does sending one in a message, once per
 * message however many times it appears. Keys are what a reaction's emojiKey
 * is (see `reactionKey`): the emoji itself, or `custom:<id>`, so a tally entry
 * and a reaction name the same thing. The tally is a preference, so it follows
 * the user between devices.
 */

import { buildCustomEmojiKey, reactionFromKey } from "./reactions.js";
import type { ICustomEmoji, IMessageReactionInput } from "./types/api.base.js";
import {
  CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE,
  MAX_EMOJI_USAGE_ENTRIES,
  MAX_PINNED_REACTIONS,
  type IEmojiUsage,
} from "./types/const.js";

export type EmojiUsage = Record<string, IEmojiUsage>;

/** One of the user's pinned or most used emoji, offered as a one-tap reaction. */
export interface QuickReaction {
  /** the tally's key, which is also the reaction's emojiKey */
  key: string;
  reaction: IMessageReactionInput;
  /** set when the emoji is a custom one */
  customEmoji?: ICustomEmoji;
  /** the emoji itself, or `:name:` for a custom one */
  label: string;
  /** chosen by the user, rather than there for being used most */
  pinned: boolean;
}

/** How many quick reactions a message offers, every one of which may be pinned. */
export const QUICK_REACTION_COUNT = MAX_PINNED_REACTIONS;

/** Happy, sad, laughing, thumbs up and a heart: shown until the user's own fill the row. */
export const DEFAULT_QUICK_REACTIONS = ["😀", "😢", "😂", "👍", "❤️"];

/** Most used first; between equals, the most recently used. */
export function rankEmojiUsage(usage: EmojiUsage | undefined): string[] {
  return Object.entries(usage ?? {})
    .sort(([, a], [, b]) => b.count - a.count || b.lastUsedAt - a.lastUsedAt)
    .map(([key]) => key);
}

/**
 * The tally with each of `keys` used once more, at `now`.
 *
 * Past the size limit the least used drop off, oldest first, but never one
 * just used - otherwise a new favourite could never get in.
 */
export function recordEmojiUses(usage: EmojiUsage | undefined, keys: readonly string[], now: number): EmojiUsage {
  const next: EmojiUsage = { ...usage };
  const used = new Set(keys);
  for (const key of used) {
    next[key] = { count: (next[key]?.count ?? 0) + 1, lastUsedAt: now };
  }

  const ranked = rankEmojiUsage(next);
  for (let index = ranked.length - 1; index >= 0 && Object.keys(next).length > MAX_EMOJI_USAGE_ENTRIES; index -= 1) {
    if (!used.has(ranked[index])) delete next[ranked[index]];
  }
  return next;
}

/**
 * The emoji for the quick reaction row: those the user pinned, in their
 * order, then the most used that can still be reacted with, then the
 * defaults, never the same one twice. However often others are used, they
 * only fill the slots the pinned leave.
 */
export function quickReactionKeys(
  usage: EmojiUsage | undefined,
  isAvailable: (key: string) => boolean,
  pinned: readonly string[] = [],
  count = QUICK_REACTION_COUNT,
): string[] {
  const keys: string[] = [];
  for (const key of [...pinned, ...rankEmojiUsage(usage), ...DEFAULT_QUICK_REACTIONS]) {
    if (keys.length >= count) break;
    if (!keys.includes(key) && reactionFromKey(key) && isAvailable(key)) keys.push(key);
  }
  return keys;
}

/**
 * The quick reaction row as it stands, from the user's preferences and the
 * custom emoji they can pick from: a custom emoji is offered only while
 * `customById` has it, so one whose pack is switched off makes room.
 */
export function quickReactions(
  usage: EmojiUsage | undefined,
  pinned: readonly string[] | undefined,
  customById: ReadonlyMap<number, ICustomEmoji>,
): QuickReaction[] {
  const pins = new Set(pinned);
  const isAvailable = (key: string) => {
    const reaction = reactionFromKey(key);
    return !!reaction && ("emoji" in reaction || customById.has(reaction.customEmojiId));
  };
  return quickReactionKeys(usage, isAvailable, pinned).map((key) => {
    const reaction = reactionFromKey(key)!;
    const customEmoji = "customEmojiId" in reaction ? customById.get(reaction.customEmojiId) : undefined;
    return { key, reaction, customEmoji, label: customEmoji ? `:${customEmoji.name}:` : key, pinned: pins.has(key) };
  });
}

/**
 * The pinned quick reactions with `key` dropped on slot `slot` of the row.
 *
 * Pinned emoji lead the row, so one dropped past the last pinned lands just
 * after it. One already pinned moves; a new one goes in at the slot, and when
 * every slot is pinned it takes that slot's place.
 */
export function pinQuickReaction(pinned: readonly string[] | undefined, key: string, slot: number): string[] {
  const rest = (pinned ?? []).filter((entry) => entry !== key);
  const full = rest.length >= QUICK_REACTION_COUNT;
  const at = Math.max(0, Math.min(Math.trunc(slot), rest.length, QUICK_REACTION_COUNT - 1));
  const next = [...rest];
  next.splice(at, full ? 1 : 0, key);
  return next.slice(0, QUICK_REACTION_COUNT);
}

export function unpinQuickReaction(pinned: readonly string[] | undefined, key: string): string[] {
  return (pinned ?? []).filter((entry) => entry !== key);
}

// one emoji as it is typed: a flag, a keycap, or a pictograph with its
// variation selector, skin tone or tag sequence, and any joined to it. a
// regular expression rather than Intl.Segmenter, which Hermes lacks
const EMOJI_SEQUENCE =
  /\p{Regional_Indicator}{2}|[#*0-9]️?⃣|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier}|[\u{E0020}-\u{E007F}])*(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})*)*/gu;
// drawn as emoji: those that are by default, or asked to be with U+FE0F, plus
// skin tones, joined sequences, keycaps and flags. a bare © or ™ is text
const EMOJI_PRESENTATION = /\p{Emoji_Presentation}|️|‍|\p{Emoji_Modifier}|⃣|\p{Regional_Indicator}{2}/u;
const CUSTOM_EMOJI_TOKEN = new RegExp(CUSTOM_EMOJI_TOKEN_PATTERN_SOURCE, "g");

/**
 * The emoji in a message, each once: custom emoji that `customEmojiId` can
 * resolve from their `:name:`, then standard emoji as written.
 */
export function emojiInMessage(content: string, customEmojiId: (name: string) => number | undefined): string[] {
  const keys = new Set<string>();

  for (const match of content.matchAll(CUSTOM_EMOJI_TOKEN)) {
    const id = customEmojiId(match[1].toLowerCase());
    if (id !== undefined) keys.add(buildCustomEmojiKey(id));
  }

  for (const [emoji] of content.matchAll(EMOJI_SEQUENCE)) {
    if (EMOJI_PRESENTATION.test(emoji)) keys.add(emoji);
  }

  return Array.from(keys);
}
