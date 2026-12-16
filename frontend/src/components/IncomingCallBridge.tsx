import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";
import { Phone, PhoneOff } from "lucide-react";
import { SocketEventType } from "@refract-chat/sdk";

import { useCurrentUser, useIsDoNotDisturb, useOwnStatus } from "../hooks/useCurrentUser";
import { useSocket } from "../contexts/SocketContext";
import { useLivekit } from "../contexts/LivekitContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useOpenConversation } from "../hooks/useOpenConversation";
import { appAudio } from "../lib/audio";
import { isWindowFocused, showDesktopNotification, type DesktopNotification } from "../lib/notifications";
import { electronAPI } from "../lib/electron";
import { UserAvatar } from "./UserAvatar";
import { useConversations } from "../hooks/useConversations";
import { preventToastClickAfterSwipe, ToastDismissButton } from "./ToastControls";

/**
 * How long to ring before giving up.
 *
 * A backstop, not the main path: the caller hanging up sends a cancel. It only
 * matters when that never arrives, which happens if the LiveKit webhooks that
 * report a room emptying are not reachable.
 */
const RING_TIMEOUT_MS = 45_000;

interface ActiveRing {
  toastId: string | number;
  timeoutId: ReturnType<typeof setTimeout>;
  notification: DesktopNotification | null;
}

interface IncomingCallCardProps {
  callerId: number;
  callerName: string;
  channelLabel: string | null;
  onAccept: () => void;
  onDecline: () => void;
}

function IncomingCallCard({ callerId, callerName, channelLabel, onAccept, onDecline }: IncomingCallCardProps) {
  return (
    <div
      onClickCapture={preventToastClickAfterSwipe}
      className="relative flex w-full items-center gap-3 rounded-lg border border-foreground/10 bg-popover/95 p-3 pr-11 text-popover-foreground shadow-lg glass-menu">
      <ToastDismissButton onDismiss={onDecline} />
      <UserAvatar
        userId={callerId}
        name={callerName}
        size="lg"
        avatarClassName="w-11 h-11 border border-foreground/15 animate-pulse"
      />

      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold">{callerName}</div>
        <div className="truncate text-xs text-foreground/60">
          {channelLabel ? `Incoming call · ${channelLabel}` : "Incoming call"}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5" onPointerDown={(event) => event.stopPropagation()}>
        <button
          type="button"
          onClick={onDecline}
          title="Decline"
          className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-red-500/15 text-red-400 transition-colors hover:bg-red-500/25">
          <PhoneOff size={16} />
        </button>
        <button
          type="button"
          onClick={onAccept}
          title="Accept"
          className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-green-500/20 text-green-400 transition-colors hover:bg-green-500/30">
          <Phone size={16} />
        </button>
      </div>
    </div>
  );
}

/**
 * Rings on an incoming direct-message call and offers accept / decline.
 *
 * The server tells every other member of the channel that a call started; this
 * decides whether it is a call *this* client should ring for, which needs the
 * connection state only the client has.
 */
export function IncomingCallBridge(): null {
  const { socket } = useSocket();
  const { preferences } = usePreferences();
  const { joinRTC, connectedChannelId } = useLivekit();
  const privateChannels = useConversations();
  const currentUser = useCurrentUser();
  const currentUserStatus = useOwnStatus();
  const isDoNotDisturb = useIsDoNotDisturb();
  const openConversation = useOpenConversation();

  const activeRingsRef = useRef<Map<number, ActiveRing>>(new Map());

  // the handler is registered once, so everything it reads goes through a ref
  const latestRef = useRef({
    preferences,
    connectedChannelId,
    privateChannels,
    currentUser,
    joinRTC,
    openConversation,
  });
  latestRef.current = { preferences, connectedChannelId, privateChannels, currentUser, joinRTC, openConversation };

  const stopRing = useCallback((channelId: number) => {
    const ring = activeRingsRef.current.get(channelId);
    if (!ring) return;

    // dropped first so this is safe to re-enter: dismissing the toast fires the
    // toast's own onDismiss, which calls back in here. Without this the two
    // would call each other until the stack ran out.
    activeRingsRef.current.delete(channelId);

    clearTimeout(ring.timeoutId);
    toast.dismiss(ring.toastId);
    ring.notification?.close();

    // the ringtone is shared, so it only stops once nothing is ringing
    if (activeRingsRef.current.size === 0) {
      appAudio.stop("call");
    }
  }, []);

  // never leave a ringtone playing behind an unmounted component
  useEffect(() => {
    const rings = activeRingsRef.current;
    return () => {
      rings.forEach((ring) => {
        clearTimeout(ring.timeoutId);
        toast.dismiss(ring.toastId);
        ring.notification?.close();
      });
      rings.clear();
      appAudio.stop("call");
    };
  }, []);

  // answering by any means (including walking into the channel) stops the ring
  useEffect(() => {
    if (currentUserStatus === "dnd") Array.from(activeRingsRef.current.keys()).forEach(stopRing);
  }, [currentUserStatus, stopRing]);

  useEffect(() => {
    if (connectedChannelId === null) return;
    stopRing(connectedChannelId);
  }, [connectedChannelId, stopRing]);

  useEffect(() => {
    if (!currentUser?.id) return;

    const unsubscribeRinging = socket.on(SocketEventType.CHANNEL_CALL_RINGING, (data: any) => {
      const channelId = Number(data?.channelId);
      const caller = data?.caller as { id: number; username: string } | undefined;

      if (!Number.isFinite(channelId) || !caller?.id) return;

      const {
        preferences: prefs,
        connectedChannelId: inChannelId,
        privateChannels: dms,
        currentUser: user,
      } = latestRef.current;

      if (isDoNotDisturb() || !(prefs.enableCallRinging ?? true)) return;

      // the server's own guard should cover this, but a self-ring would be
      // both confusing and impossible to silence
      if (Number(caller.id) === Number(user?.id)) return;

      // already in this call, so this is someone else joining, not a call to answer
      if (inChannelId === channelId) return;

      // re-ringing an already ringing channel would stack toasts
      if (activeRingsRef.current.has(channelId)) return;

      const channel = dms.find((item) => item.id === channelId);
      const isGroup = (channel?.members?.length ?? 0) > 2;
      const channelLabel = isGroup ? "Group call" : null;

      const accept = async () => {
        stopRing(channelId);
        if (await latestRef.current.openConversation(channelId, channel)) {
          void latestRef.current.joinRTC(channelId);
        }
      };

      const decline = () => stopRing(channelId);

      const toastId = toast.custom(
        () => (
          <IncomingCallCard
            callerId={caller.id}
            callerName={caller.username || "Someone"}
            channelLabel={channelLabel}
            onAccept={accept}
            onDecline={decline}
          />
        ),
        {
          duration: Infinity,
          // dismissing the toast by any route has to silence the ringtone too,
          // or it would keep looping until the timeout with nothing on screen
          onDismiss: () => stopRing(channelId),
        },
      );

      const notification = !isWindowFocused()
        ? showDesktopNotification({
            title: `${caller.username || "Someone"} is calling`,
            body: channelLabel ?? "Incoming call",
            tag: `call-${channelId}`,
            // a missed call is worth more than a notification that fades
            requireInteraction: true,
            onClick: accept,
          })
        : null;

      const timeoutId = setTimeout(() => stopRing(channelId), RING_TIMEOUT_MS);

      activeRingsRef.current.set(channelId, { toastId, timeoutId, notification });

      appAudio.play("call");
      if (prefs.flashOnNotification ?? true) electronAPI.flashWindow();
    });

    const unsubscribeCancelled = socket.on(SocketEventType.CHANNEL_CALL_CANCELLED, (data: any) => {
      const channelId = Number(data?.channelId);
      if (Number.isFinite(channelId)) stopRing(channelId);
    });

    const unsubscribeRoomFinished = socket.on(SocketEventType.CHANNEL_ROOM_FINISHED, (data: any) => {
      const channelId = Number(data?.channelId);
      if (Number.isFinite(channelId)) stopRing(channelId);
    });

    // answered on another of this account's devices: it is no longer ringing for anyone here
    const unsubscribeJoined = socket.on(SocketEventType.CHANNEL_PARTICIPANT_JOINED, (data: any) => {
      const channelId = Number(data?.channelId);
      const joinedId = Number(data?.user?.id);
      if (Number.isFinite(channelId) && joinedId === Number(latestRef.current.currentUser?.id)) stopRing(channelId);
    });

    return () => {
      unsubscribeRinging();
      unsubscribeCancelled();
      unsubscribeRoomFinished();
      unsubscribeJoined();
    };
  }, [socket, currentUser?.id, stopRing]);

  return null;
}
