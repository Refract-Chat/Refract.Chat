import { useCallback, useMemo, useRef } from "react";
import {
  pinQuickReaction,
  quickReactions,
  recordEmojiUses,
  unpinQuickReaction,
  type EmojiUsage,
  type QuickReaction,
} from "@refract-chat/sdk";

import { usePreferences } from "../contexts/PreferencesContext";
import { useEmojiPacks } from "./useEmojiPacks";

const NO_PINS: readonly string[] = [];

/**
 * The user's emoji tally (the SDK's emojiUsage) and a way to add to it.
 *
 * The latest tally is kept in a ref as well, so two uses before the next
 * render - a reaction and a send, say - both count.
 */
export function useEmojiUsage(): {
  emojiUsage: EmojiUsage | undefined;
  recordEmojiUse: (keys: readonly string[]) => void;
} {
  const { preferences, updatePreferences } = usePreferences();
  const latestRef = useRef(preferences.emojiUsage);
  latestRef.current = preferences.emojiUsage;

  const recordEmojiUse = useCallback(
    (keys: readonly string[]) => {
      if (keys.length === 0) return;
      const next = recordEmojiUses(latestRef.current, keys, Date.now());
      latestRef.current = next;
      updatePreferences({ emojiUsage: next });
    },
    [updatePreferences],
  );

  return { emojiUsage: preferences.emojiUsage, recordEmojiUse };
}

/**
 * The quick reaction row as it stands: pinned first, then the most used that
 * can still be reacted with (a custom emoji only while its pack is on), then
 * the defaults.
 */
export function useQuickReactions(): QuickReaction[] {
  const { preferences } = usePreferences();
  const { enabledEmojiPacks } = useEmojiPacks();
  const pinned = preferences.pinnedReactions ?? NO_PINS;

  return useMemo(() => {
    const customById = new Map(enabledEmojiPacks.flatMap((pack) => pack.emojis).map((emoji) => [emoji.id, emoji]));
    return quickReactions(preferences.emojiUsage, pinned, customById);
  }, [preferences.emojiUsage, pinned, enabledEmojiPacks]);
}

/** Choosing the quick reactions: pinning emoji to the row, and starting the row afresh. */
export function useQuickReactionPins() {
  const { preferences, updatePreferences } = usePreferences();
  const pinned = preferences.pinnedReactions ?? NO_PINS;
  const latestRef = useRef(pinned);
  latestRef.current = pinned;

  const save = useCallback(
    (next: string[]) => {
      latestRef.current = next;
      updatePreferences({ pinnedReactions: next });
    },
    [updatePreferences],
  );

  return {
    pinned,
    /** pin `key` at `slot` of the row; see pinQuickReaction */
    pin: useCallback((key: string, slot: number) => save(pinQuickReaction(latestRef.current, key, slot)), [save]),
    unpin: useCallback((key: string) => save(unpinQuickReaction(latestRef.current, key)), [save]),
    /** forget every emoji used and every pin, so the row is the defaults again */
    reset: useCallback(() => {
      latestRef.current = NO_PINS;
      updatePreferences({ emojiUsage: {}, pinnedReactions: [] }, { immediate: true });
    }, [updatePreferences]),
  };
}
