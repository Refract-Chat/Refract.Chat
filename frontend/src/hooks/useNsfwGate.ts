import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { IChannel } from "@refract-chat/sdk";

import { usePreferences } from "../contexts/PreferencesContext";
import { selectionStore } from "../lib/stores/selectionStore";

/** whether an 18+ channel's warning stands, given the channel consented to */
export function isNsfwBlocked(
  channel: Pick<IChannel, "id" | "isNsfw"> | undefined,
  alwaysShow: boolean,
  consentedChannelId: number | null,
): boolean {
  return !!channel?.isNsfw && !alwaysShow && consentedChannelId !== channel.id;
}

export interface NsfwGate {
  blocked: boolean;
  /** I'm 18 or older; `alwaysShow` also stops asking for any channel */
  accept: (alwaysShow: boolean) => void;
}

function useAccept(channel: Pick<IChannel, "id"> | undefined, consent: (channelId: number) => void) {
  const { updatePreferences } = usePreferences();
  return useCallback(
    (alwaysShow: boolean) => {
      if (!channel) return;
      if (alwaysShow) updatePreferences({ alwaysShowNsfwChannels: true }, { immediate: true });
      consent(channel.id);
    },
    [channel?.id, consent, updatePreferences],
  );
}

/** the open channel's warning: accepting it lasts until something else is opened (lib/stores/selectionStore) */
export function useOpenChannelNsfwGate(channel: Pick<IChannel, "id" | "isNsfw"> | undefined): NsfwGate {
  const { preferences } = usePreferences();
  const consented = useSyncExternalStore(selectionStore.nsfwConsent.subscribe, selectionStore.nsfwConsent.get);
  return {
    blocked: isNsfwBlocked(channel, !!preferences.alwaysShowNsfwChannels, consented),
    accept: useAccept(channel, selectionStore.nsfwConsent.accept),
  };
}

/** a split pane's warning: accepting it lasts while the pane shows that channel */
export function usePaneNsfwGate(channel: Pick<IChannel, "id" | "isNsfw"> | undefined): NsfwGate {
  const { preferences } = usePreferences();
  const [consented, setConsented] = useState<number | null>(null);
  useEffect(() => {
    if (preferences.alwaysShowNsfwChannels) setConsented(null);
  }, [preferences.alwaysShowNsfwChannels]);
  return {
    blocked: isNsfwBlocked(channel, !!preferences.alwaysShowNsfwChannels, consented),
    accept: useAccept(channel, setConsented),
  };
}
