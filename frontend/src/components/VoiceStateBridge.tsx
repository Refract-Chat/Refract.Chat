import { useEffect, useRef } from "react";
import { api, VoiceStatePublisher } from "@refract-chat/sdk";
import { useLivekit } from "../contexts/LivekitContext";
import { useSocket } from "../contexts/SocketContext";

/** Share audio status even while the caller is viewing another conversation. */
export function VoiceStateBridge() {
  const { connectedChannelId, isConnected, localParticipantSid, isMicrophoneEnabled, isDeafened } = useLivekit();
  const { isConnected: socketConnected } = useSocket();
  const publisher = useRef<VoiceStatePublisher | null>(null);

  useEffect(() => {
    if (!isConnected || connectedChannelId == null || !localParticipantSid) return;
    const current = new VoiceStatePublisher((state) =>
      api.live.setVoiceState(connectedChannelId, { ...state, participantSid: localParticipantSid }),
    );
    publisher.current = current;
    return () => {
      current.stop();
      publisher.current = null;
    };
  }, [isConnected, connectedChannelId, localParticipantSid]);

  useEffect(() => {
    publisher.current?.update({ isMuted: !isMicrophoneEnabled, isDeaf: isDeafened });
  }, [isConnected, connectedChannelId, localParticipantSid, isMicrophoneEnabled, isDeafened]);

  const previouslyConnected = useRef(socketConnected);
  useEffect(() => {
    if (socketConnected && !previouslyConnected.current) publisher.current?.republish();
    previouslyConnected.current = socketConnected;
  }, [socketConnected]);

  return null;
}
