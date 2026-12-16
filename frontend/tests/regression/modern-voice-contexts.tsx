import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { Track } from "livekit-client";

export const MIN_CALL_VOLUME = 0;
export { MAX_CALL_VOLUME } from "../../src/lib/callVolume";
const listeners = new Set<() => void>();
const participants = [
  { sid: "self", identity: "self", name: "You", isLocal: true, isSpeaking: false, isMicrophoneEnabled: true },
  // voice names people by username; "Maya" is their nickname in the call's server
  { sid: "peer", identity: "peer", name: "maya.k", isLocal: false, isSpeaking: true, isMicrophoneEnabled: true },
  { sid: "quiet", identity: "quiet", name: "Jules", isLocal: false, isSpeaking: false, isMicrophoneEnabled: false },
];
let state = {
  participants,
  animationsEnabled: true,
  connecting: false,
  isMicrophoneEnabled: true,
  isCameraEnabled: false,
  isDeafened: false,
  isScreenSharing: false,
  hiddenWebcams: {} as Record<number, boolean>,
  // whether Maya's camera is on, which gives the room the stream view
  peerCamera: false,
  // whether Jules's account is known yet, which wraps their card in a user menu
  julesKnown: true,
  actions: [] as unknown[][],
};
const update = (next: Partial<typeof state>) => {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
};
const record = (...action: unknown[]) => update({ actions: [...state.actions, action] });
export const useFixtureState = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
export const control = {
  soundboard: (sid: string, playing: boolean) =>
    update({
      participants: state.participants.map((participant) =>
        participant.sid === sid ? { ...participant, isSoundboardPlaying: playing } : participant,
      ),
    }),
  speaking: (sid: string, speaking: boolean) =>
    update({
      participants: state.participants.map((participant) =>
        participant.sid === sid ? { ...participant, isSpeaking: speaking } : participant,
      ),
    }),
  roster: (count: number) =>
    update({
      participants: Array.from(
        { length: count },
        (_, index) =>
          participants[index] ?? {
            sid: `guest-${index + 1}`,
            identity: `guest-${index + 1}`,
            name: `Guest ${index + 1}`,
            isLocal: false,
            isSpeaking: false,
            isMicrophoneEnabled: true,
          },
      ),
    }),
  motion: (enabled: boolean) => update({ animationsEnabled: enabled }),
  connecting: (connecting: boolean) => update({ connecting }),
  hideCamera: (hidden: boolean) => update({ hiddenWebcams: { 2: hidden } }),
  peerCamera: (on: boolean) =>
    update({
      peerCamera: on,
      participants: state.participants.map((participant) =>
        participant.sid === "peer" ? { ...participant, hasCamera: on } : participant,
      ),
    }),
  share: (sharing: boolean) =>
    update({
      isScreenSharing: sharing,
      participants: state.participants.map((participant) =>
        participant.isLocal ? { ...participant, hasScreenShare: sharing } : participant,
      ),
    }),
  knowJules: (known: boolean) => update({ julesKnown: known }),
  snapshot: () => state,
};
export const useTheme = () => ({ animationsEnabled: useFixtureState().animationsEnabled });
export const useMotion = () => ({ still: !useFixtureState().animationsEnabled, hidden: false });
export function useLivekit() {
  const snapshot = useFixtureState();
  return {
    ...snapshot,
    connectedChannelId: 11,
    connectionState: "connected",
    isConnected: !snapshot.connecting,
    isLoading: false,
    toggleMicrophone: async () => {
      update({ isMicrophoneEnabled: !state.isMicrophoneEnabled });
      record("microphone");
    },
    toggleDeafen: () => {
      update({ isDeafened: !state.isDeafened });
      record("deafen");
    },
    toggleCamera: async () => {
      update({ isCameraEnabled: !state.isCameraEnabled });
      record("camera");
    },
    stopScreenShare: async () => {
      control.share(false);
      record("stop-share");
    },
    leaveRTC: () => record("leave"),
  };
}
const camera = {
  participant: participants[1],
  source: Track.Source.Camera,
  publication: { isEnabled: true, track: {}, trackSid: "peer-camera" },
};
const tracks = [camera];
export const useTracks = () => (useFixtureState().peerCamera ? tracks : []);
export const TrackRefContext = createContext<typeof camera | null>(null);
export const VideoTrack = ({ className }: { className?: string }) => (
  <div className={className} data-camera-identity={useContext(TrackRefContext)?.participant.identity}>
    Camera
  </div>
);
export const useFixtureData = () => {
  const { julesKnown } = useFixtureState();
  return {
    activitiesSupported: true,
    channels: [{ id: 11, type: "SERVER_VOICE", serverId: 1, name: "The sofa" }],
    privateChannels: [],
    servers: [{ id: 1, name: "Sound & Signal" }],
    currentUser: { id: 1, username: "you", displayName: "You" },
    getUserIdByGuid: (identity: string) =>
      identity.startsWith("guest-") ? Number(identity.slice(6)) : identity === "peer" ? 2 : julesKnown ? 3 : undefined,
    getDisplayName: (userId: number, serverId?: number | null, fallback?: string) =>
      userId === 2 && serverId === 1 ? "Maya" : (fallback ?? "Unknown"),
    hasChannelPermission: (permission: string) => permission === "connect",
    getUser: () => undefined,
  };
};
export const useProfileViewModel = () => null;
export const ProfileView = () => null;
export const StreamViewersBadge = () => null;
export const useOpenConversation = () => async (channelId: number) => {
  record("open", channelId);
  return true;
};
export const UserMenu = ({ children }: { children: ReactNode }) => children;
export const UserAvatar = ({ name, className }: { name: string; className: string }) => (
  <span className={className} aria-hidden>
    {name.slice(0, 1)}
  </span>
);
export const ScreenShareSettingsPopover = () => <button type="button">Share screen</button>;
export const ScreenShareContextMenu = ({ children }: { children: ReactNode }) => <>{children}</>;
export const CallAudioMenuItems = () => null;
export const SoundboardPopover = () => null;

// src/hooks/useCurrentUser, from this fixture's own signed-in user
export const useCurrentUser = () => useFixtureData().currentUser;
export const useOwnStatus = () => "offline";
export const useIsDoNotDisturb = () => () => false;
// src/hooks/useInstanceConfig: the instance settings this fixture gives its data
export const useInstanceConfig = () => useFixtureData();
// src/hooks/useUsers and src/hooks/useDisplayName, from the same fixture data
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
export const useDisplayName = () => useFixtureData().getDisplayName;
