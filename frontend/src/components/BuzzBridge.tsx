import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { SocketEventType } from "@refract-chat/sdk";

import { usePeerSettings } from "../hooks/usePeerSettings";
import { useCurrentUser, useIsDoNotDisturb, useOwnStatus } from "../hooks/useCurrentUser";
import { useSocket } from "../contexts/SocketContext";
import { appAudio } from "../lib/audio";
import { getPrivateChannelDisplayName } from "../lib/channelNames";
import { useConversations } from "../hooks/useConversations";
import { selectionStore } from "../lib/stores/selectionStore";

/** Matches the `buzz-shake` animation in index.css. */
const SHAKE_DURATION_MS = 600;

/**
 * Shakes the window when someone buzzes you.
 *
 * The server already restricts buzzing to private channels and to once a
 * minute per sender, so this does not re-check either; what it does enforce is
 * the *receiving* side of that - a muted peer cannot shake your screen, which
 * is a decision only the client holds the settings for.
 */
export function BuzzBridge(): null {
  const { socket } = useSocket();
  const { selectChannel } = selectionStore;
  const privateChannels = useConversations();
  const { isPeerMuted } = usePeerSettings();
  const currentUser = useCurrentUser();
  const currentUserStatus = useOwnStatus();
  const isDoNotDisturb = useIsDoNotDisturb();

  const latestRef = useRef({ currentUser, privateChannels, isPeerMuted, selectChannel });
  latestRef.current = { currentUser, privateChannels, isPeerMuted, selectChannel };

  const shakeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const buzzToasts = useRef(new Set<string | number>());
  useEffect(() => {
    if (currentUserStatus !== "dnd") return;
    if (shakeTimeoutRef.current) clearTimeout(shakeTimeoutRef.current);
    document.getElementById("root")?.classList.remove("buzz-shaking");
    buzzToasts.current.forEach((id) => toast.dismiss(id));
    buzzToasts.current.clear();
  }, [currentUserStatus]);

  useEffect(
    () => () => {
      if (shakeTimeoutRef.current) clearTimeout(shakeTimeoutRef.current);
      document.getElementById("root")?.classList.remove("buzz-shaking");
    },
    [],
  );

  useEffect(() => {
    if (!currentUser?.id) return;

    const unsubscribe = socket.on(SocketEventType.CHANNEL_BUZZ, (data: any) => {
      const channelId = Number(data?.channelId);
      const sender = data?.sender as { id: number; username: string } | undefined;

      if (!Number.isFinite(channelId) || !sender?.id) return;

      const {
        currentUser: user,
        privateChannels: dms,
        isPeerMuted: muted,
        selectChannel: goToChannel,
      } = latestRef.current;

      // the server excludes the sender, but a self-buzz would be absurd enough
      // to be worth refusing outright
      if (Number(sender.id) === Number(user?.id)) return;
      if (isDoNotDisturb() || muted(sender.id)) return;

      const root = document.getElementById("root");
      if (root) {
        // restarting the animation needs the class gone for a frame, or a
        // second buzz during the first one does nothing at all
        root.classList.remove("buzz-shaking");
        void root.offsetWidth;
        root.classList.add("buzz-shaking");

        if (shakeTimeoutRef.current) clearTimeout(shakeTimeoutRef.current);
        shakeTimeoutRef.current = setTimeout(() => {
          root.classList.remove("buzz-shaking");
          shakeTimeoutRef.current = null;
        }, SHAKE_DURATION_MS);
      }

      appAudio.play("danger", { interrupt: true });

      const channel = dms.find((item) => item.id === channelId);
      const channelLabel = channel && user?.id ? getPrivateChannelDisplayName(channel, user.id) : null;

      const toastId = toast(`${sender.username || "Someone"} buzzed you`, {
        description: channelLabel ?? undefined,
        duration: 4000,
        onDismiss: ({ id }) => {
          buzzToasts.current.delete(id);
        },
        onAutoClose: ({ id }) => {
          buzzToasts.current.delete(id);
        },
        action: { label: "Open", onClick: () => goToChannel(channelId, { refreshHistory: true }) },
      });
      buzzToasts.current.add(toastId);
    });

    return unsubscribe;
  }, [socket, currentUser?.id]);

  return null;
}
