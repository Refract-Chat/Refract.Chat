import React from "react";
import { createRoot } from "react-dom/client";
import { api } from "@refract-chat/sdk";
import { Toaster } from "sonner";
import ElectronTitleBar from "../../src/components/ElectronTitleBar";
import { LivekitProvider, useLivekit } from "../../src/contexts/LivekitContext.tsx?updateRestartRegression";
import { VoiceRejoinBridge } from "../../src/components/VoiceRejoinBridge.tsx?updateRestartRegression";
import { finishBootstrap } from "./update-restart-contexts";

const joins: number[] = [];
api.live.getLivekitToken = async (channelId: number) => {
  joins.push(channelId);
  if (new URLSearchParams(location.search).has("rejectJoin")) throw new Error("Channel unavailable");
  return { participantToken: "fresh-token", serverUrl: "wss://voice.test", roomName: "channel-42" };
};
api.live.releaseTemporaryAccess = async () => {};
Object.assign(window, {
  electronAPI: {
    isElectron: true,
    getUpdateStatus: async () => ({ appVersion: "1.0", status: { state: "ready", version: "2.0" } }),
    onUpdateStatus: () => () => {},
    installUpdate: () => location.reload(),
  },
});

function Probe() {
  const voice = useLivekit();
  Object.assign(window, {
    updateRestartProbe: {
      finishBootstrap,
      async connect(muted = false, deafened = false) {
        await voice.joinRTC(42);
        voice._updateRoomState({ isConnected: true, connectionState: "connected" });
        voice._updateLocalState({ isMicrophoneEnabled: !muted });
        if (deafened) voice.toggleDeafen();
      },
      leave: voice.leaveRTC,
      state: () => ({
        joins,
        channelId: voice.connectedChannelId,
        microphoneEnabled: voice.initialMicrophoneEnabled,
        deafened: voice.isDeafened,
        token: voice.livekitToken,
        error: voice.error,
      }),
    },
  });
  return <ElectronTitleBar />;
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LivekitProvider>
      <Probe />
      <VoiceRejoinBridge />
      <Toaster />
    </LivekitProvider>
  </React.StrictMode>,
);
