import { useCallback, useEffect, useRef, useState } from "react";
import { api, toApiErrorResponse, type IActivitySession } from "@refract-chat/sdk";
import { toast } from "sonner";
import { useLivekit } from "../contexts/LivekitContext";
import { useCurrentUser } from "./useCurrentUser";
import { useOpenConversation } from "./useOpenConversation";
import { activitySessions } from "../lib/activities";
import { callContentFocus } from "../lib/callContentFocus";

/** Open the call's activity from its sidebar entry or notification. */
export function useJoinActivity() {
  const { isConnected, connectedChannelId } = useLivekit();
  const user = useCurrentUser();
  const openConversation = useOpenConversation();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(true);
  const latest = useRef({ isConnected, connectedChannelId, user });
  latest.current = { isConnected, connectedChannelId, user };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const join = useCallback(
    async (session: IActivitySession): Promise<boolean> => {
      if (pending.current || !latest.current.user) return false;
      const sessionIsCurrent = () => mounted.current && activitySessions.get(session.channelId)?.id === session.id;
      if (!sessionIsCurrent()) return false;
      const inCall = () => latest.current.isConnected && latest.current.connectedChannelId === session.channelId;

      // Opening another voice channel follows the normal voice-join flow. Its
      // stage offers the activity after the voice connection is established.
      if (!inCall()) return openConversation(session.channelId, undefined, { isCurrent: sessionIsCurrent });

      pending.current = true;
      setBusy(true);
      try {
        let next = activitySessions.get(session.channelId)!;
        if (!next.participantIds.includes(latest.current.user.id)) {
          const requested = next;
          const response = await api.activity.join(session.channelId);
          if (!sessionIsCurrent() || !inCall()) return false;
          const current = activitySessions.get(session.channelId)!;
          // A newer socket membership update wins over a delayed HTTP reply.
          if (current !== requested) next = current;
          else {
            if (!response.session || response.session.id !== session.id) return false;
            next = response.session;
            activitySessions.set(session.channelId, next);
          }
          if (!next.participantIds.includes(latest.current.user!.id)) return false;
        }
        const isCurrent = () => sessionIsCurrent() && inCall();
        const opened = await openConversation(session.channelId, undefined, { isCurrent });
        if (!opened || !isCurrent()) return false;
        callContentFocus.request(session.channelId, { kind: "activity", sessionId: next.id });
        return true;
      } catch (error) {
        if (sessionIsCurrent() && inCall()) {
          toast.error(toApiErrorResponse(error).message || "Could not join the activity. Try again.");
        }
        return false;
      } finally {
        pending.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [openConversation],
  );

  return { join, busy };
}
