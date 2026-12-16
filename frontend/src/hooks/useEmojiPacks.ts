import { useCallback, useMemo, useSyncExternalStore } from "react";
import { enabledEmojiPacks as switchedOn } from "@refract-chat/sdk";

import { usePreferences } from "../contexts/PreferencesContext";
import { emojiStore } from "../lib/stores/emojiStore";

/** The instance's custom emoji (lib/stores/emojiStore), and which packs this user has left switched on. */
export function useEmojiPacks() {
  const {
    packs: emojiPacks,
    emojis: customEmojis,
    byName: customEmojiByName,
  } = useSyncExternalStore(emojiStore.subscribe, emojiStore.get);
  const { preferences, updatePreferences } = usePreferences();

  /** Packs the user has left switched on; see the SDK's enabledEmojiPacks. */
  const enabledEmojiPacks = useMemo(
    () => switchedOn(emojiPacks, preferences.disabledEmojiPacks),
    [emojiPacks, preferences.disabledEmojiPacks],
  );

  const setEmojiPackEnabled = useCallback(
    (slug: string, enabled: boolean) => {
      const disabled = new Set(preferences.disabledEmojiPacks ?? []);
      if (enabled) disabled.delete(slug);
      else disabled.add(slug);
      updatePreferences({ disabledEmojiPacks: Array.from(disabled) });
    },
    [preferences.disabledEmojiPacks, updatePreferences],
  );

  return { emojiPacks, customEmojis, customEmojiByName, enabledEmojiPacks, setEmojiPackEnabled };
}
