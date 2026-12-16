import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { api, SocketEventType, type IClientPreferences } from "@refract-chat/sdk";
import { DataBootstrap } from "../../src/components/DataBootstrap";
import { NotificationSettingsProvider } from "../../src/contexts/NotificationSettingsContext";
import { usePreferences } from "../../src/contexts/PreferencesContext";
import { useLiveChannel } from "../../src/hooks/useLiveChannels";
import { LivekitProvider, useLivekit } from "../../src/contexts/LivekitContext.tsx?quietPreferencesRegression";
import { PreferencesProvider, deliver, user } from "./contexts";
import { appAudio } from "../../src/lib/audio";
import { CallVolumeControls } from "../../src/components/CallVolumeControls.tsx?volumeControlsRegression";
import { NotificationsSettings } from "../../src/components/settings/NotificationsSettings";
import { useMovedData } from "./movedData";
import "./styles.css";

Object.assign(user, { guid: "quiet-owner", preferences: {} });
const volumeControls = new URLSearchParams(location.search).has("volumeControls");
if (new URLSearchParams(location.search).has("legacyVolumes")) {
  Object.assign(user, {
    preferences: {
      livekitAudioConfig: { inputVolume: 400, outputVolume: 250, voiceVolume: 300, streamVolume: 150 },
      soundboardVolume: 400,
      notificationVolume: 400,
    },
  });
  localStorage.setItem("chat-app-stream-volumes", JSON.stringify({ remote: 400 }));
}
const writes: { at: number; preferences: IClientPreferences }[] = [];
const callSounds: { action: string; sound: string }[] = [];
const pendingCalls: { resolve: () => void; reject: () => void }[] = [];
if (new URLSearchParams(location.search).has("outgoingCall")) {
  appAudio.play = (sound) => {
    callSounds.push({ action: "play", sound });
    return 1;
  };
  appAudio.stop = (sound) => {
    if (sound) callSounds.push({ action: "stop", sound });
  };
  api.live.getLivekitToken = () =>
    new Promise((resolve, reject) =>
      pendingCalls.push({
        resolve: () => resolve({ participantToken: "call-token", serverUrl: "wss://voice.test", roomName: "call" }),
        reject: () => reject(new Error("Call unavailable")),
      }),
    );
  api.live.releaseTemporaryAccess = async () => {};
}
const echo = (preferences: IClientPreferences) =>
  deliver(SocketEventType.USER_UPDATE, {
    user: { ...user, preferences: structuredClone(preferences) },
  });

Object.assign(api.instance, { getLocalDetails: async () => ({ instanceDetails: {} }) });
Object.assign(api.emoji, { listEmojis: async () => ({ packs: [] }) });
Object.assign(api.peer, { getPeerSettings: async () => ({ peerSettings: [] }) });
Object.assign(api.notifications, { getSettings: async () => ({ servers: [], channels: [] }) });
Object.assign(api.notifications, { getDevices: async () => ({ devices: [] }) });
Object.assign(api.server, { getUserServers: async () => ({ servers: [] }) });
Object.assign(api.channel, { getPrivateChannels: async () => ({ channels: [] }) });
Object.assign(api.live, {
  getPrivateLiveData: async () => ({ channels: [] }),
  getServersLiveData: async () => ({ channels: [] }),
});
Object.assign(api.read, { getChannelUnreadCounts: async () => ({ unreadCounts: {}, mentionCounts: {} }) });
Object.assign(api.friends, {
  getFriends: async () => ({ friendships: [] }),
  getIncomingFriendRequests: async () => ({ requests: [] }),
  getOutgoingFriendRequests: async () => ({ requests: [] }),
  getBlockedUsers: async () => ({ blocked: [] }),
});
Object.assign(api.user, {
  updateUserPreferences: async (preferences: IClientPreferences) => {
    writes.push({ at: Date.now(), preferences: structuredClone(preferences) });
    // The real endpoint echoes the private user through this socket event.
    echo(preferences);
    return { preferences };
  },
});

function Probe() {
  const data = useMovedData();
  const liveCall = useLiveChannel(42);
  const voice = useLivekit();
  const prefs = usePreferences();
  Object.assign(window, {
    quietPreferences: {
      writes,
      echo,
      preferences: prefs.preferences,
      audio: voice.audioSettings,
      video: voice.videoSettings,
      screen: voice.screenShareSettings,
      connected: voice.isConnected,
      streamVolumes: voice.streamVolumes,
      setInputVolume: (value: number) => voice.updateAudioSettings({ inputVolume: value }),
      setPttSound: (enabled: boolean, volume: number) =>
        voice.updateAudioSettings({ pushToTalkSoundEnabled: enabled, pushToTalkSoundVolume: volume }),
      setVideoFrameRate: (value: number) => voice.updateVideoSettings({ frameRate: value }),
      setScreenQuality: (value: "720p" | "1080p" | "1440p") => voice.updateScreenShareSettings({ quality: value }),
    },
    outgoingCallProbe: {
      sounds: callSounds,
      pending: pendingCalls.length,
      outgoing: voice.outgoingCallChannelId,
      liveUserIds: liveCall?.users?.map((person: { id: number }) => person.id) ?? [],
      start: voice.startCallRTC,
      join: voice.joinRTC,
      leave: voice.leaveRTC,
      fail: () => pendingCalls.shift()?.reject(),
      resolve: () => pendingCalls.shift()?.resolve(),
      answer: (channelId: number, userId = 9) =>
        deliver(SocketEventType.CHANNEL_PARTICIPANT_JOINED, {
          channelId,
          user: { id: userId },
          channelLive: { users: [{ id: userId }], isCall: true },
        }),
    },
  });
  return (
    <>
      <output data-testid="ready">
        {String(prefs.isLoaded && !data.isLoadingInitialData && !data.initialDataError)}
      </output>
      {volumeControls && (
        <>
          <section aria-label="Settings volume controls">
            <CallVolumeControls layout="settings" />
          </section>
          <section aria-label="Menu volume controls">
            <CallVolumeControls />
          </section>
          <section aria-label="Notifications page">
            <NotificationsSettings />
          </section>
        </>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <PreferencesProvider>
      <NotificationSettingsProvider>
        <DataBootstrap>
          <LivekitProvider>
            <Probe />
          </LivekitProvider>
        </DataBootstrap>
      </NotificationSettingsProvider>
    </PreferencesProvider>
  </MemoryRouter>,
);
