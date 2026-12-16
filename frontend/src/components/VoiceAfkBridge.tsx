import { useEffect, useRef } from "react";
import { api, getServerAfkTimeout } from "@refract-chat/sdk";
import { useLivekit } from "../contexts/LivekitContext";
import { useSocket } from "../contexts/SocketContext";
import { useLiveChannel } from "../hooks/useLiveChannels";
import { useServers } from "../hooks/useServers";
import { useChannel } from "../hooks/useChannels";

/** Publishes inactivity for the connected call, including while another channel is open. */
export function VoiceAfkBridge() {
  const servers = useServers();
  const { connectedChannelId, isConnected, participants, localParticipantSid } = useLivekit();
  const connectedCall = useLiveChannel(connectedChannelId);
  const { isConnected: socketConnected } = useSocket();
  const channel = useChannel(connectedChannelId);
  const serverId = channel?.serverId ?? connectedCall?.serverId;
  const server = servers.find((entry) => entry.id === serverId);
  const timeoutSeconds = getServerAfkTimeout(server?.config);
  const speaking = participants.some(
    (person) =>
      (person.isLocal || person.sid === localParticipantSid) && person.isSpeaking && person.isMicrophoneEnabled,
  );
  const state = useRef({ timeoutSeconds, speaking, socketConnected });
  state.current = { timeoutSeconds, speaking, socketConnected };
  const republish = useRef<(() => void) | null>(null);
  const markActivity = useRef<(() => void) | null>(null);
  const previousSocketConnected = useRef(socketConnected);

  useEffect(() => {
    if (!isConnected || connectedChannelId == null) return;
    let lastActivity = Date.now();
    let published: boolean | undefined;
    let pending = false;
    let stopped = false;
    let retryAt = 0;
    let publicationVersion = 0;

    const check = async () => {
      if (stopped) return;
      const now = Date.now();
      if (state.current.speaking) lastActivity = now;
      const timeout = state.current.timeoutSeconds;
      const isAfk = timeout > 0 && now - lastActivity >= timeout * 1000;
      if (!state.current.socketConnected || pending || published === isAfk || now < retryAt) return;
      pending = true;
      const requestVersion = publicationVersion;
      try {
        await api.live.setAfk(connectedChannelId, isAfk);
        if (requestVersion === publicationVersion) {
          published = isAfk;
          retryAt = 0;
        }
      } catch {
        // The join webhook may not have arrived yet, or the connection is recovering.
        if (requestVersion === publicationVersion) retryAt = Date.now() + 5_000;
      } finally {
        pending = false;
      }
    };
    republish.current = () => {
      publicationVersion++;
      published = undefined;
      retryAt = 0;
      void check();
    };
    const active = () => {
      lastActivity = Date.now();
      void check();
    };
    markActivity.current = active;
    const events = ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"] as const;
    for (const event of events) window.addEventListener(event, active, { passive: true });
    const timer = window.setInterval(() => void check(), 1_000);
    void check();
    return () => {
      stopped = true;
      republish.current = null;
      markActivity.current = null;
      window.clearInterval(timer);
      for (const event of events) window.removeEventListener(event, active);
    };
  }, [connectedChannelId, isConnected]);

  useEffect(() => {
    // Capture even a short speech burst between the one-second checks, and
    // clear an AFK icon as soon as the microphone becomes active.
    if (speaking) markActivity.current?.();
  }, [speaking]);

  useEffect(() => {
    // A transport reconnect is not user activity. Restore the current AFK
    // status without granting an inactive person a fresh timer.
    if (socketConnected && !previousSocketConnected.current) republish.current?.();
    previousSocketConnected.current = socketConnected;
  }, [socketConnected]);

  return null;
}
