import { useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import type { IChannel } from "@refract-chat/sdk";
import { toast } from "sonner";

import { useCurrentUser } from "./useCurrentUser";
import { OPEN_CONVERSATION_EVENT } from "../lib/shell";
import { channelStore } from "../lib/stores/channelStore";
import { conversationStore } from "../lib/stores/conversationStore";
import { selectionStore } from "../lib/stores/selectionStore";
import { serverStore } from "../lib/stores/serverStore";

/**
 * Open a notification's conversation even when another server or page is on
 * screen. Conversations and servers are looked up when it is called, so the
 * caller does not render for every message or server change.
 */
export function useOpenConversation() {
  const { selectServer, selectChannel } = selectionStore;
  const currentUser = useCurrentUser();
  const navigate = useNavigate();
  const latest = useRef({ currentUser, selectServer, selectChannel });
  latest.current = { currentUser, selectServer, selectChannel };
  const requestVersion = useRef(0);

  return useCallback(
    async (
      channelId: number,
      knownChannel?: IChannel,
      options?: { preserveSplit?: boolean; isCurrent?: () => boolean },
    ): Promise<boolean> => {
      const version = ++requestVersion.current;
      const state = latest.current;
      if (!state.currentUser?.id || options?.isCurrent?.() === false) return false;

      try {
        let target =
          conversationStore.get(channelId) ??
          channelStore.channel(channelId) ??
          (knownChannel?.id === channelId ? knownChannel : undefined);

        // Not every server's channels are loaded. A stale membership or
        // failed lookup for one server must not hide a channel in another one.
        if (!target) {
          for (const server of serverStore.all()) {
            try {
              const layout = channelStore.get(server.id).loaded
                ? channelStore.get(server.id)
                : await channelStore.load(server.id);
              target = layout.channels.find((channel) => channel.id === channelId);
            } catch {
              continue;
            }
            if (target) break;
          }
        }

        // A later click or account change takes priority over a slow lookup.
        if (
          version !== requestVersion.current ||
          latest.current.currentUser?.id !== state.currentUser.id ||
          options?.isCurrent?.() === false
        )
          return false;
        if (!target) throw new Error("Channel is no longer available");

        window.dispatchEvent(
          new CustomEvent(OPEN_CONVERSATION_EVENT, {
            detail: { channelId, preserveSplit: options?.preserveSplit === true },
          }),
        );
        latest.current.selectServer(target.serverId ?? null);
        latest.current.selectChannel(channelId, { refreshHistory: true });
        void navigate("/");
        return true;
      } catch (error) {
        if (options?.isCurrent?.() === false) return false;
        console.error("failed to open notification channel", error);
        toast.error("Couldn't open this conversation. Please try again.");
        return false;
      }
    },
    [navigate],
  );
}
