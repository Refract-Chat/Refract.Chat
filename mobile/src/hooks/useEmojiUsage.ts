import { useCallback, useMemo, useRef } from "react";

import { enabledEmojiPacks, quickReactions, recordEmojiUses, type QuickReaction } from "@refract-chat/sdk";

import { usePreferences } from "../contexts/PreferencesContext";
import { useCustomEmoji } from "./useCustomEmoji";

/**
 * The user's emoji tally (the SDK's emojiUsage), shared with the web through
 * preferences, and a way to add to it. The latest tally is kept in a ref as
 * well, so two uses before the next render - a reaction and a send - both count.
 */
export function useEmojiUsage() {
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
 * The quick reaction row, as the web's hover toolbar has it: the user's
 * pinned (chosen on the web), then their most used that can still be reacted
 * with (a custom emoji only while its pack is on), then the defaults.
 */
export function useQuickReactions(): QuickReaction[] {
  const { preferences } = usePreferences();
  const { packs } = useCustomEmoji();

  return useMemo(() => {
    const enabled = enabledEmojiPacks(packs, preferences.disabledEmojiPacks);
    const customById = new Map(enabled.flatMap((pack) => pack.emojis).map((emoji) => [emoji.id, emoji]));
    return quickReactions(preferences.emojiUsage, preferences.pinnedReactions, customById);
  }, [packs, preferences.disabledEmojiPacks, preferences.emojiUsage, preferences.pinnedReactions]);
}
