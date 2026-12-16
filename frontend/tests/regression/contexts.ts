import { useMemo, useSyncExternalStore } from "react";
import { api, type IUserInstanceRole } from "@refract-chat/sdk";
import { callContentFocus } from "../../src/lib/callContentFocus";
import {
  PreferencesProvider as ActualPreferencesProvider,
  usePreferences as useActualPreferences,
} from "../../src/contexts/PreferencesContext.tsx?actual";

export const user = { id: 1, guid: "self-guid", username: "owner", activeStatus: "online" };
// DataStoresBridge loads invitations on sign-in; individual calendar fixtures override this empty inbox.
Object.assign(api.calendar, { invitations: async () => ({ success: true, invitations: [], unreadCount: 0 }) });
const profileSettingsFixture = new URLSearchParams(location.search).has("profileSettings");
if (profileSettingsFixture) {
  const visibility = new URLSearchParams(location.search).get("searchVisibility");
  if (visibility === "everyone" || visibility === "mutual_servers" || visibility === "nobody")
    Object.assign(user, { searchVisibility: visibility });
}
// Preference fixtures exercise the actual debounced API persistence.
// Other regression fixtures continue to use their deterministic local store.
const actualPreferences = ["cssPreferences", "serverFavourites", "glassPreferences", "nsfwChannels"].some((fixture) =>
  new URLSearchParams(location.search).has(fixture),
);
export const PreferencesProvider = ActualPreferencesProvider;
const handlers = new Map<string, Set<(data: any) => void>>();
/** what the page sent over the socket, in order */
export const socketEmits: [string, unknown][] = [];
/** how the server answers an emitWithAck, by event; anything not named here succeeds */
export const socketAnswers: Record<string, unknown> = {};
const socket = {
  on(event: string, handler: (data: any) => void) {
    if (!handlers.has(event)) handlers.set(event, new Set());
    handlers.get(event)!.add(handler);
    return () => handlers.get(event)!.delete(handler);
  },
  emit(event: string, data?: unknown) {
    socketEmits.push([event, data]);
  },
  emitWithAck(event: string, data?: unknown) {
    socketEmits.push([event, data]);
    return Promise.resolve(socketAnswers[event] ?? { success: true });
  },
};
export function deliver(event: string, data: any) {
  handlers.get(event)?.forEach((handler) => handler(data));
}
let socketConnected = true;
const socketListeners = new Set<() => void>();
export function setSocketConnected(connected: boolean) {
  socketConnected = connected;
  socketListeners.forEach((listener) => listener());
}
const subscribeSocket = (listener: () => void) => {
  socketListeners.add(listener);
  return () => socketListeners.delete(listener);
};
export const useSocket = () => ({
  socket,
  isConnected: useSyncExternalStore(subscribeSocket, () => socketConnected),
});
export const authActions: string[] = [];
let instanceRole: IUserInstanceRole = new URLSearchParams(location.search).has("review") ? "ADMIN" : "USER";
if (new URLSearchParams(location.search).get("approvalRole") === "MOD") instanceRole = "MOD";
const authListeners = new Set<() => void>();
let authUserRevision = 0;
const usernameFixture = new URLSearchParams(location.search).has("ownUsername");
// an account that signed in with a provider only, so it has no password to confirm deletion with
const oauthOnlyFixture = new URLSearchParams(location.search).has("oauthOnly");
const authMethodsFixture = usernameFixture
  ? [{ id: 1, method: "email", methodIdent: "owner@example.test" }]
  : oauthOnlyFixture
    ? [{ id: 2, method: "github", methodIdent: "owner" }]
    : undefined;
const subscribeAuth = (listener: () => void) => {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
};
export function setAuthInstanceRole(next: IUserInstanceRole) {
  instanceRole = next;
  authListeners.forEach((listener) => listener());
}
// a fixture that owns the account's sign-in methods: the list it holds is what the page shows, and
// refreshing the user reads the list back from the server the fixture stubs
type MethodsFixture = { list: unknown[] };
const methodsFixture = (): MethodsFixture | undefined => (globalThis as any).__accountMethods;
const updateUser = (patch: Record<string, unknown>) => {
  Object.assign(user, patch);
  authUserRevision++;
  authListeners.forEach((listener) => listener());
};
export const useAuth = () => {
  const revision = useSyncExternalStore(subscribeAuth, () => authUserRevision);
  // Production auth replaces the user object on an update. Preserve that
  // identity change so preference providers observe cross-session updates.
  // A few hook fixtures change the account id directly before forcing a render.
  const authUser = useMemo(() => ({ ...user }), [revision, user.id]);
  return {
    user: authUser,
    updateUser,
    token: "test",
    isAuthenticated: true,
    instanceRole: useSyncExternalStore(subscribeAuth, () => instanceRole),
    authMethods: methodsFixture()?.list ?? authMethodsFixture,
    refreshUser: async () => {
      if (!usernameFixture && !methodsFixture() && !profileSettingsFixture) return;
      const response = await api.auth.getCurrentUser();
      Object.assign(user, response.user);
      const fixture = methodsFixture();
      if (fixture && response.methods) fixture.list = response.methods;
      authUserRevision++;
      authListeners.forEach((listener) => listener());
    },
    logout: () => {
      authActions.push("logout");
    },
    handleSessionRevoked: () => {
      authActions.push("logout");
    },
    renewRefusedSession: () => undefined,
  };
};
const preferences = {
  enableToastNotifications: true,
  enableDesktopNotifications: true,
  autoplayGifs: !new URLSearchParams(location.search).has("stillGifs"),
  flashOnNotification: !new URLSearchParams(location.search).has("noFlash"),
  ...(new URLSearchParams(location.search).has("noEmoticons") ? { convertEmoticons: false } : {}),
  // absent mirrors your own camera, as a real account does
  ...(new URLSearchParams(location.search).has("unmirrored") ? { mirrorCamera: false } : {}),
};
export const usePreferences = () => {
  const actual = useActualPreferences();
  return actualPreferences
    ? actual
    : {
        preferences,
        isLoaded: new URLSearchParams(location.search).has("beam"),
        updatePreferences(next: Record<string, unknown>) {
          Object.assign(preferences, next);
        },
      };
};
export const voiceJoins: number[] = [];
export const streamRequests: { channelId: number; identity: string }[] = [];
const pendingVoiceJoins: { resolve: () => void; reject: (reason: Error) => void }[] = [];
export function finishVoiceJoin(error?: string) {
  const pending = pendingVoiceJoins.shift();
  if (error) pending?.reject(new Error(error));
  else pending?.resolve();
}
export const audioSettingsUpdates: Record<string, unknown>[] = [];
export const voiceLeaves: number[] = [];
// the real LivekitContext exports these for the volume sliders; this module
// stands in for it, so it has to as well or every page fails to load
export { MIN_CALL_VOLUME, MAX_CALL_VOLUME } from "../../src/lib/callVolume";
// read on every render, so a test can put this client into a call and then
// cause a render to pick it up
const privateCall = Number(new URLSearchParams(location.search).get("privateCall")) || null;
export const livekitState = { isConnected: privateCall !== null, isDeafened: false, participants: [] as any[] };
const voiceListeners = new Set<() => void>();
const subscribeVoice = (listener: () => void) => {
  voiceListeners.add(listener);
  return () => voiceListeners.delete(listener);
};
export function notifyVoiceState() {
  livekitState.participants = [...livekitState.participants];
  voiceListeners.forEach((listener) => listener());
}
let cameraEnabled = false;
let refuseNextCamera = false;
const cameraListeners = new Set<() => void>();
const subscribeCamera = (listener: () => void) => {
  cameraListeners.add(listener);
  return () => cameraListeners.delete(listener);
};
/** The camera transport boundary; the shell and stage remain production components. */
export const cameraFixture = {
  attempts: [] as boolean[],
  publish: (_enabled: boolean) => {},
  refuseNext: () => {
    refuseNextCamera = true;
  },
};
const toggleCamera = async () => {
  const enabling = !cameraEnabled;
  cameraFixture.attempts.push(enabling);
  if (refuseNextCamera) {
    refuseNextCamera = false;
    return;
  }
  cameraFixture.publish(enabling);
  cameraEnabled = enabling;
  cameraListeners.forEach((listener) => listener());
  const channelId = privateCall ?? (new URLSearchParams(location.search).has("voice") ? 11 : null);
  if (enabling && channelId !== null && livekitState.isConnected)
    callContentFocus.request(channelId, { kind: "camera", identity: "local" });
};
let hiddenWebcams: Record<number, boolean> = {};
const webcamListeners = new Set<() => void>();
const subscribeWebcams = (listener: () => void) => {
  webcamListeners.add(listener);
  return () => webcamListeners.delete(listener);
};
const recordVoiceJoin = async (channelId: number) => {
  voiceJoins.push(channelId);
  if (new URLSearchParams(location.search).has("delayStreamJoin")) {
    await new Promise<void>((resolve, reject) => pendingVoiceJoins.push({ resolve, reject }));
  }
};
export const useLivekit = () => ({
  isCameraEnabled: useSyncExternalStore(subscribeCamera, () => cameraEnabled),
  toggleCamera,
  hiddenWebcams: useSyncExternalStore(subscribeWebcams, () => hiddenWebcams),
  setWebcamHidden: (userId: number, hidden: boolean) => {
    hiddenWebcams = { ...hiddenWebcams, [userId]: hidden };
    webcamListeners.forEach((listener) => listener());
  },
  isConnected: livekitState.isConnected,
  isDeafened: livekitState.isDeafened,
  isMicrophoneEnabled: livekitState.participants.find((person) => person.isLocal)?.isMicrophoneEnabled ?? false,
  localParticipantSid: livekitState.participants.find((person) => person.isLocal)?.sid ?? null,
  connectedChannelId: privateCall ?? (new URLSearchParams(location.search).has("voice") ? 11 : null),
  participants: useSyncExternalStore(subscribeVoice, () => livekitState.participants),
  // the call panel shown while connected reads these
  connectionState: livekitState.isConnected ? "connected" : "disconnected",
  screenShareSettings: {
    quality: "1080p",
    frameRate: 30,
    audioEnabled: true,
    audioBitrate: 256000,
  },
  microphonePublishOptions: {},
  audioInputDeviceId: "",
  audioSettings: {
    inputVolume: 100,
    outputVolume: 100,
    voiceVolume: 100,
    streamVolume: 100,
    noiseSuppressionMode: "enhanced",
    // `?pushToTalk` talks with V
    inputMode: new URLSearchParams(location.search).has("pushToTalk") ? "pushToTalk" : "voiceActivity",
    autoSensitivity: true,
    sensitivityDb: -50,
    pushToTalkKey: new URLSearchParams(location.search).has("pushToTalk")
      ? { kind: "key", code: "KeyV", label: "V" }
      : null,
    pushToTalkReleaseMs: 200,
    // `?pushToMute` mutes with M, while voice activity is the input mode
    pushToMuteKey: new URLSearchParams(location.search).has("pushToMute")
      ? { kind: "key", code: "KeyM", label: "M" }
      : null,
  },
  updateAudioSettings: (update: Record<string, unknown>) => {
    audioSettingsUpdates.push(update);
  },
  audioOutputDeviceId: "",
  setAudioDevice: async () => {},
  joinRTC: recordVoiceJoin,
  startCallRTC: recordVoiceJoin,
  outgoingCallChannelId: null,
  requestedStream: null,
  requestStream: (channelId: number, identity: string) => {
    streamRequests.push({ channelId, identity });
  },
  clearRequestedStream: () => {},
  leaveRTC: () => {
    voiceLeaves.push(privateCall ?? 11);
  },
});
