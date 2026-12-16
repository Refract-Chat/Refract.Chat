import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useLivekit } from "../../contexts/LivekitContext";
import { usePreferences } from "../../contexts/PreferencesContext";
import { useCurrentUser, useOwnStatus } from "../../hooks/useCurrentUser";
import { useDisplayName } from "../../hooks/useDisplayName";
import { useActivitySession } from "../../hooks/useActivitySession";
import { useJoinActivity } from "../../hooks/useJoinActivity";
import { activitySessions } from "../../lib/activities";
import { channelStore } from "../../lib/stores/channelStore";

/** Invite people already in voice when someone starts an activity there. */
export function ActivityNotificationsBridge(): null {
  const { isConnected, connectionState, connectedChannelId } = useLivekit();
  const currentUser = useCurrentUser();
  const status = useOwnStatus();
  const { preferences } = usePreferences();
  const getDisplayName = useDisplayName();
  const { join } = useJoinActivity();
  const channelId = isConnected && connectionState === "connected" ? connectedChannelId : null;
  useActivitySession(channelId);
  const latest = useRef({ currentUser, status, preferences, getDisplayName, join });
  latest.current = { currentUser, status, preferences, getDisplayName, join };
  const enabled = preferences.enableToastNotifications && status !== "dnd";

  useEffect(() => {
    if (channelId === null || !enabled) return;
    let activeToast: string | number | undefined;
    let primed = activitySessions.has(channelId);
    const dismiss = () => {
      if (activeToast !== undefined) toast.dismiss(activeToast);
      activeToast = undefined;
    };
    const unsubscribe = activitySessions.subscribe((change) => {
      if (change.channelId !== channelId) return;
      const { session, previous, source } = change;
      // The first state establishes a baseline. A membership event can beat
      // the initial snapshot, and must not announce an old activity as new.
      if (!primed) {
        primed = true;
        return;
      }
      const { currentUser: user, status, preferences, getDisplayName, join } = latest.current;
      if (!session || session.id !== previous?.id || (user && session.participantIds.includes(user.id))) dismiss();
      // Snapshots on entry/reconnect and membership updates are not starts.
      if (!session || source !== "event" || session.id === previous?.id || !user) return;
      if (!preferences.enableToastNotifications || status === "dnd") return;
      if (session.startedBy === user.id || session.participantIds.includes(user.id)) return;
      const channel = channelStore.channel(channelId);
      const name = getDisplayName(session.startedBy, channel?.serverId, "Someone");
      activeToast = toast(`${session.activity.name} started`, {
        description: `${name} started an activity in ${channel?.name || "your voice channel"}. Join in!`,
        duration: 10_000,
        action: { label: "Join activity", onClick: () => void join(session) },
      });
    });
    return () => {
      unsubscribe();
      dismiss();
    };
  }, [channelId, enabled]);

  return null;
}
