import type { IMessageReactionInput } from "./types/api.base.js";

/** Persisted key prefix for custom reactions and the user's emoji usage tally. */
const CUSTOM_EMOJI_KEY_PREFIX = "custom:";

export function buildCustomEmojiKey(customEmojiId: number): string {
  return `${CUSTOM_EMOJI_KEY_PREFIX}${customEmojiId}`;
}

/** Reject partial numeric strings and ids that cannot be represented exactly. */
export function parseCustomEmojiKey(key: string): number | null {
  if (!key.startsWith(CUSTOM_EMOJI_KEY_PREFIX)) return null;
  const suffix = key.slice(CUSTOM_EMOJI_KEY_PREFIX.length);
  if (!/^[1-9]\d*$/.test(suffix)) return null;
  const id = Number(suffix);
  return Number.isSafeInteger(id) ? id : null;
}

export function reactionKey(reaction: IMessageReactionInput): string {
  return "emoji" in reaction ? reaction.emoji : buildCustomEmojiKey(reaction.customEmojiId);
}

export function reactionFromKey(key: string): IMessageReactionInput | null {
  if (!key.startsWith(CUSTOM_EMOJI_KEY_PREFIX)) return key ? { emoji: key } : null;
  const customEmojiId = parseCustomEmojiKey(key);
  return customEmojiId === null ? null : { customEmojiId };
}
