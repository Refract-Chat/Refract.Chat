import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, SocketEventType, VoiceDisconnectReason, type IVoiceDisconnectReason } from "@refract-chat/sdk";
import { useLivekit } from "../contexts/LivekitContext";
import { useSocket } from "../contexts/SocketContext";

/**
 * Follows what the server does to this user's call: a moderator moving or
 * disconnecting them, and the call ending here because they joined another one
 * on another device (a person is in one call at a time).
 *
 * Every device of the user hears these, so only the client actually in the
 * source call follows a move, and only the one in the named call leaves when
 * disconnected.
 */
export function VoiceMoveBridge() {
  const { socket } = useSocket();
  const { connectedChannelId, isConnected, joinRTC, leaveRTC } = useLivekit();
  const [temporaryChannelId, setTemporaryChannelId] = useState<number | null>(null);
  const latest = useRef({ connectedChannelId, joinRTC, leaveRTC });
  latest.current = { connectedChannelId, joinRTC, leaveRTC };
  const moving = useRef(false);
  useEffect(
    () =>
      socket.on(
        SocketEventType.VOICE_MOVE_REQUESTED,
        (event: { sourceChannelId: number; channelId: number; temporary?: boolean }) => {
          if (
            moving.current ||
            latest.current.connectedChannelId !== event.sourceChannelId ||
            !Number.isSafeInteger(event.channelId) ||
            event.channelId <= 0 ||
            event.channelId === event.sourceChannelId
          )
            return;
          moving.current = true;
          setTemporaryChannelId(event.temporary ? event.channelId : null);
          void latest.current.joinRTC(event.channelId).finally(() => {
            moving.current = false;
          });
        },
      ),
    [socket],
  );
  useEffect(
    () =>
      socket.on(SocketEventType.VOICE_DISCONNECTED, (event: { channelId: number; reason?: IVoiceDisconnectReason }) => {
        if (latest.current.connectedChannelId !== event?.channelId) return;
        // leaveRTC also marks the channel as left, so selecting it again does
        // not immediately rejoin
        latest.current.leaveRTC();
        // a call that just stops would otherwise look like a dropped connection
        if (event.reason === VoiceDisconnectReason.JOINED_ELSEWHERE) {
          toast.info("You joined a call on another device, so this one ended.", { id: "voice-joined-elsewhere" });
        }
      }),
    [socket],
  );
  useEffect(() => {
    if (!isConnected || connectedChannelId !== temporaryChannelId || temporaryChannelId === null) return;
    const timer = setInterval(() => {
      // Keep access alive only while this client is still in the moved call.
      void api.live.getChannelLiveData(temporaryChannelId).catch(() => {});
    }, 60_000);
    return () => clearInterval(timer);
  }, [connectedChannelId, isConnected, temporaryChannelId]);
  return null;
}
