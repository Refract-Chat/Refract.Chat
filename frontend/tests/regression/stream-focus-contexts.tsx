import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { Track } from "livekit-client";

export const MIN_CALL_VOLUME = 0;
export { MAX_CALL_VOLUME } from "../../src/lib/callVolume";
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const parameters = new URLSearchParams(location.search);
const participants = [
  { sid: "local-sid", identity: "local", name: "You", isLocal: true },
  { sid: "first-sid", identity: "first", name: "First", isLocal: false },
  { sid: "target-sid", identity: "target", name: "Target", isLocal: false },
].map((participant) => ({
  ...participant,
  isSpeaking: participant.identity === "first",
  isMicrophoneEnabled: participant.identity !== "target",
  hasScreenShare: true,
  hasCamera: false,
}));
type StreamRequest = { channelId: number; identity: string; requestId: number };
let state = {
  requestedStream: null as StreamRequest | null,
  connectedChannelId: 11 as number | null,
  isScreenSharing: parameters.has("host"),
  compact: parameters.has("compact"),
  // false once the viewer has gone to another channel, leaving the call's page
  onCallPage: true,
  actions: [] as unknown[][],
};
function record(...action: unknown[]) {
  state = { ...state, actions: [...state.actions, action] };
  notify();
}
function makeTrack(participant: (typeof participants)[number], source: Track.Source, generation = "") {
  const basePublication = {
    trackSid: `${participant.sid}-${source}${generation}`,
    source,
    isEnabled: true,
    track: { mediaStreamTrack: { readyState: "live" } },
  };
  // Local publications cannot be subscribed to. Keeping the fixture faithful
  // catches attempts to treat the host's preview as a remote watched stream.
  const publication = participant.isLocal
    ? basePublication
    : {
        ...basePublication,
        isDesired: true,
        setSubscribed(subscribed: boolean) {
          this.isDesired = subscribed;
          record("subscription", participant.identity, source, subscribed);
        },
      };
  return { participant, source, publication };
}
let allTracks = participants.flatMap((participant) => [
  makeTrack(participant, Track.Source.ScreenShare),
  makeTrack(participant, Track.Source.ScreenShareAudio),
]);
let tracks = parameters.has("deferred")
  ? allTracks.filter((track) => track.participant.identity !== "target")
  : allTracks;
let requestId = 0;
let localShareGeneration = 0;
const requestStream = (channelId: number, identity: string) => {
  state = { ...state, requestedStream: { channelId, identity, requestId: ++requestId } };
  notify();
};
const clearRequestedStream = (id: number) => {
  if (state.requestedStream?.requestId !== id) return;
  state = { ...state, requestedStream: null };
  record("consumed", id);
};
export const control = {
  /** only these people share their screens, for a fixture about one share */
  only(identities: string[]) {
    allTracks = allTracks.filter((track) => identities.includes(track.participant.identity));
    tracks = tracks.filter((track) => identities.includes(track.participant.identity));
    notify();
  },
  request(channelId = 11, identity = "target") {
    requestStream(channelId, identity);
  },
  arrive() {
    tracks = allTracks;
    state = { ...state };
    notify();
  },
  screens(enabled: boolean) {
    tracks = enabled ? allTracks : [];
    participants.forEach((participant) => {
      participant.hasScreenShare = enabled;
    });
    state = { ...state, isScreenSharing: parameters.has("host") && enabled };
    notify();
  },
  connect(channelId: number | null) {
    state = { ...state, connectedChannelId: channelId };
    notify();
  },
  expand() {
    state = { ...state, compact: false };
    notify();
  },
  collapse() {
    state = { ...state, compact: true };
    notify();
  },
  leave() {
    state = { ...state, onCallPage: false };
    notify();
  },
  // back to the call's channel from the sidebar, without asking for a stream
  back() {
    state = { ...state, onCallPage: true };
    notify();
  },
  // whose cameras are on, by identity; each one is a stream with a window of its own
  cameras(identities: string[]) {
    tracks = [
      ...tracks.filter((track) => track.source !== Track.Source.Camera),
      ...participants
        .filter((participant) => identities.includes(participant.identity))
        .map((participant) => makeTrack(participant, Track.Source.Camera)),
    ];
    participants.forEach((participant) => {
      participant.hasCamera = identities.includes(participant.identity);
    });
    state = { ...state };
    notify();
  },
  localShare(enabled: boolean) {
    if (enabled) {
      const local = participants[0];
      const generation = `-${++localShareGeneration}`;
      allTracks = [
        ...allTracks.filter((track) => !track.participant.isLocal),
        makeTrack(local, Track.Source.ScreenShare, generation),
        makeTrack(local, Track.Source.ScreenShareAudio, generation),
      ];
      tracks = allTracks;
    } else {
      for (const track of tracks.filter((track) => track.participant.isLocal)) {
        track.publication.track.mediaStreamTrack.readyState = "ended";
      }
      tracks = tracks.filter((track) => !track.participant.isLocal);
    }
    participants[0].hasScreenShare = enabled;
    state = { ...state, isScreenSharing: enabled };
    record("local-share", enabled);
  },
  snapshot: () => state,
};
export function useFixtureState() {
  return useSyncExternalStore(subscribe, () => state);
}
export function useLivekit() {
  const snapshot = useFixtureState();
  return {
    ...snapshot,
    participants,
    localParticipantSid: "local-sid",
    hiddenWebcams: {},
    streamVolumes: {},
    streamViewers: {},
    clearRequestedStream,
    requestStream,
    setStreamVolume() {},
  };
}
// going back to the call from the floating player opens its channel
export const useOpenConversation = () => async (channelId: number) => {
  state = { ...state, onCallPage: true };
  record("open", channelId);
  return true;
};
export const useFixtureData = () => ({
  channels: [{ id: 11, type: "SERVER_VOICE", serverId: 1, name: "Voice channel" }],
  currentUser: { id: 1 },
  getUserIdByGuid: () => undefined,
  getDisplayName: (_userId: number, _serverId?: number | null, fallback?: string) => fallback ?? "Unknown",
  getUser: () => undefined,
});
export const useTheme = () => ({ animationsEnabled: false });
export const useMotion = () => ({ still: true, hidden: false });
export const useMaybeRoomContext = () => ({});
export function useTracks() {
  useFixtureState();
  return tracks;
}
export const TrackRefContext = createContext<(typeof tracks)[number] | null>(null);
export function VideoTrack({ className, muted }: { className?: string; muted?: boolean }) {
  const track = useContext(TrackRefContext);
  return (
    <video className={className} muted={muted} data-video-identity={track?.participant.identity}>
      Video: {track?.participant.name}
    </video>
  );
}
export const UserMenu = ({ children }: { children: ReactNode }) => children;
export const UserAvatar = () => null;
export const useProfileViewModel = () => null;
export const ProfileView = () => null;
export const StreamViewersBadge = () => null;
export const ScreenShareContextMenu = ({ children }: { children: ReactNode }) => children;
export const ScreenShareSettingsPopover = () => null;

// src/hooks/useCurrentUser, from this fixture's own signed-in user
export const useCurrentUser = () => useFixtureData().currentUser;
export const useOwnStatus = () => "offline";
export const useIsDoNotDisturb = () => () => false;
// src/hooks/useInstanceConfig: the instance settings this fixture gives its data
export const useInstanceConfig = () => useFixtureData();
// src/hooks/useUsers and src/hooks/useDisplayName, from the same fixture data
export const useUserLookup = () => useFixtureData();
// src/hooks/usePermissions: nothing is allowed in this fixture
export const usePermissions = () => ({
  hasChannelPermission: () => false,
  hasChannelPermissionIn: () => false,
  hasServerPermission: () => false,
  hasServerPermissionIn: () => false,
});
// src/hooks/useConversations: no direct messages in this fixture
export const useConversations = () => [];
// src/hooks/useChannels, from the same fixture channels
export const useChannel = (channelId: number | null | undefined) =>
  useFixtureData().channels.find((channel: { id: number }) => channel.id === channelId);
export const useDisplayName = () => useFixtureData().getDisplayName;
