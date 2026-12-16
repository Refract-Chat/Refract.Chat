import { useSyncExternalStore } from "react";

export const MIN_CALL_VOLUME = 0;
export { MAX_CALL_VOLUME } from "../../src/lib/callVolume";
const listeners = new Set<() => void>();
let state = {
  isConnected: true,
  isScreenSharing: true,
  screenShareSettings: {
    quality: "1080p",
    frameRate: 30,
    audioEnabled: !new URLSearchParams(location.search).has("silent"),
  },
  streamVolumes: {} as Record<string, number>,
  streamViewers: {} as Record<string, string[]>,
  actions: [] as unknown[][],
};
const notify = () => listeners.forEach((listener) => listener());
const setStreamViewers = (streamViewers: Record<string, string[]>) => {
  state = { ...state, streamViewers };
  notify();
};
function record(...action: unknown[]) {
  state = { ...state, actions: [...state.actions, action] };
  notify();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export function useLivekit() {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  return {
    ...snapshot,
    roomName: "Voice channel",
    connectedChannelId: 11,
    connectionState: snapshot.isConnected ? "connected" : "disconnected",
    isMicrophoneEnabled: true,
    isCameraEnabled: false,
    isDeafened: false,
    participants: [],
    _setStreamViewers: setStreamViewers,
    toggleMicrophone() {},
    toggleDeafen() {},
    toggleCamera() {},
    leaveRTC() {
      state = { ...state, isConnected: false };
      record("disconnect");
    },
    async stopScreenShare() {
      state = { ...state, isScreenSharing: false };
      record("stop");
    },
    async startScreenShare(settings: Partial<typeof state.screenShareSettings>) {
      state = { ...state, isScreenSharing: true, screenShareSettings: { ...state.screenShareSettings, ...settings } };
      record("start", settings);
      return true;
    },
    async switchScreenShareSource() {
      record("switch");
    },
    async restartScreenShareWithCurrentSource(settings: Partial<typeof state.screenShareSettings>) {
      record("apply", settings);
      if (new URLSearchParams(location.search).has("fail")) throw new Error("Capture settings were rejected.");
      state = { ...state, screenShareSettings: { ...state.screenShareSettings, ...settings } };
      notify();
    },
    setStreamVolume(identity: string, volume: number) {
      state = { ...state, streamVolumes: { ...state.streamVolumes, [identity]: volume } };
      record("volume", identity, volume);
    },
  };
}
export const recordSubscription = (kind: string, subscribed: boolean) => record("subscription", kind, subscribed);
// the call bar's return-to-call button and its audio menu are not under test here
export const useOpenConversation = () => async () => {};
export const CallAudioMenuItems = () => null;
export const useFixtureData = () => ({
  activitiesSupported: false,
  channels: [{ id: 11, type: "SERVER_VOICE", serverId: 1, name: "Voice channel" }],
  privateChannels: [],
  currentUser: { id: 1 },
  hasChannelPermission: () => false,
  streamingLimits: { screenShareMaxBitrate: 12_000_000 },
  getUserIdByGuid: () => undefined,
  getDisplayName: (_userId: number, _serverId?: number | null, fallback?: string) => fallback ?? "Unknown",
  getUser: () => undefined,
});

// src/hooks/useCurrentUser, from this fixture's own signed-in user
export const useCurrentUser = () => useFixtureData().currentUser;
export const useOwnStatus = () => "offline";
export const useIsDoNotDisturb = () => () => false;
// src/hooks/useInstanceConfig: the instance settings this fixture gives its data
export const useInstanceConfig = () => useFixtureData();
// src/hooks/useUsers and src/hooks/useDisplayName, from the same fixture data;
// the real UserAvatar under test finds no record for anyone, as getUser says
export const useUserLookup = () => useFixtureData();
// src/hooks/usePermissions, from the same fixture's channel answer; no server permissions
export const usePermissions = () => ({
  hasChannelPermission: useFixtureData().hasChannelPermission,
  hasChannelPermissionIn: () => false,
  hasServerPermission: () => false,
  hasServerPermissionIn: () => false,
});
// src/hooks/useConversations, from the same fixture's direct messages
export const useConversations = () => useFixtureData().privateChannels;
// src/hooks/useChannels, from the same fixture channels
export const useChannel = (channelId: number | null | undefined) =>
  useFixtureData().channels.find((channel: { id: number }) => channel.id === channelId);
export const useUser = () => undefined;
export const useDisplayName = () => useFixtureData().getDisplayName;
