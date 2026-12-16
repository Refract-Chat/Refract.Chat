import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { PermissionsAndroid, Platform, Vibration, type Permission } from "react-native";
import { AndroidAudioTypePresets, AudioSession, RNE2EEManager, RNKeyProvider } from "@livekit/react-native";
import {
  ConnectionQuality,
  ConnectionState,
  createLocalAudioTrack,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type LocalAudioTrack,
  type LocalVideoTrack,
  type Participant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type TrackPublication,
} from "livekit-client";

import {
  api,
  ChannelType,
  DEFAULT_CAMERA_MAX_KBPS,
  ENTRANCE_SOUND_ATTRIBUTE,
  RtcSessionController,
  SocketEventType,
  VoiceDisconnectReason,
  VoiceStatePublisher,
  toApiErrorResponse,
  type IChannel,
  type ILivekitTokenResponse,
  type IVoiceDisconnectReason,
  type RtcSession,
} from "@refract-chat/sdk";

import { startCallService, stopCallService } from "../../modules/call-service";
import { appAudio } from "../lib/appAudio";
import { stopCallAudioSession } from "../lib/callAudioSession";
import { privateChannelName } from "../lib/format";
import { areNotificationsSuppressed, dismissPushNotifications } from "../lib/pushNotifications";
import { finishIncomingCall, recordIncomingCall, type CallOutcome } from "../lib/callHistory";
import { callUserId } from "../lib/callPeople";
import { holdEncryptedAudio } from "../lib/encryptedAudio";
import { waitForVoiceAuthorization, withTimeout } from "../lib/rtcAuthorization";
import { navigationRef } from "../navigation/ref";
import { useData } from "./DataContext";
import { useDeviceSettings, type CameraFacing } from "./DeviceSettingsContext";
import { useLivePresence } from "./LivePresenceContext";
import { useSession } from "./SessionContext";
import { useSocket } from "./SocketContext";

/** a published track and who it belongs to, as LiveKit's VideoTrack takes it */
export interface TrackRef {
  participant: Participant;
  publication: TrackPublication;
  source: Track.Source;
}

export interface CallParticipant {
  // the LiveKit identity, which is the user's guid
  identity: string;
  // who that is on this instance, or null for someone it holds no record of
  userId: number | null;
  name: string;
  isLocal: boolean;
  isSpeaking: boolean;
  micOn: boolean;
  hasEntranceSound: boolean;
  camera: TrackRef | null;
  screen: TrackRef | null;
}

/**
 * Where the call this device is in has got to. A join first fetches a token
 * (`joiningChannelId`), then connects, then waits for the server to grant
 * media before the microphone opens.
 */
export type CallStatus = "idle" | "connecting" | "authorizing" | "connected" | "reconnecting";

export interface CallError {
  channelId: number;
  // the api's code, so "you may not join" reads differently from "it failed"
  code: string;
  message: string;
}

export interface IncomingCall {
  channelId: number;
  caller: { id: number; username: string };
}

interface CallValue {
  channelId: number | null;
  channel: IChannel | null;
  joiningChannelId: number | null;
  status: CallStatus;
  error: CallError | null;
  // something worth knowing that doesn't end the call, like listening only
  notice: string | null;
  room: Room | null;
  /** a call holds the phone's audio session: from setting it up until the call's teardown lets it go */
  audioSessionActive: boolean;
  participants: CallParticipant[];
  micEnabled: boolean;
  cameraEnabled: boolean;
  deafened: boolean;
  speakerOn: boolean;
  /** the lens the camera uses, chosen in Settings */
  cameraFacing: CameraFacing;
  canSpeak: boolean;
  canVideo: boolean;
  quality: ConnectionQuality;
  incomingCall: IncomingCall | null;
  outgoingCallChannelId: number | null;

  join: (channelId: number, channel?: IChannel | null) => Promise<void>;
  leave: () => void;
  toggleMic: () => Promise<void>;
  toggleCamera: () => Promise<void>;
  toggleDeafen: () => Promise<void>;
  toggleSpeaker: () => Promise<void>;
  /** start a call in a conversation, or join one there, and open it */
  startCall: (channelId: number) => void;
  acceptCall: () => void;
  declineCall: () => void;
  dismissNotice: () => void;
}

const CallContext = createContext<CallValue | null>(null);

// how long an incoming call rings with nothing answering or cancelling it
const RING_TIMEOUT_MS = 60_000;
const RING_PATTERN = [0, 700, 1300];
// a temporary grant from a move lapses unless the call is still being used
const TEMPORARY_ACCESS_KEEPALIVE_MS = 60_000;
// How long each step of a join may take before it fails instead. livekit-client
// stops timing a connection that didn't open while it asks the server why, and
// that request has no limit of its own, so an unreachable voice server would
// otherwise leave the call on "Connecting…" for minutes.
const PREPARE_TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_MS = 30_000;
// the next join waits for the last call's teardown
const DISCONNECT_TIMEOUT_MS = 5_000;

const ROOM_EVENTS = [
  // whoever was already in the room arrives during connect, when LiveKit holds back ParticipantConnected
  RoomEvent.Connected,
  RoomEvent.Reconnected,
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
  RoomEvent.TrackPublished,
  RoomEvent.TrackUnpublished,
  RoomEvent.TrackSubscribed,
  RoomEvent.TrackUnsubscribed,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.LocalTrackPublished,
  RoomEvent.LocalTrackUnpublished,
  RoomEvent.ActiveSpeakersChanged,
  RoomEvent.ParticipantNameChanged,
  RoomEvent.ParticipantMetadataChanged,
  RoomEvent.ParticipantAttributesChanged,
  RoomEvent.ParticipantPermissionsChanged,
  RoomEvent.ConnectionQualityChanged,
] as const;

const isAbort = (error: unknown) => error instanceof Error && error.name === "AbortError";

/** the host a LiveKit address points at, for an error someone can act on */
const hostOf = (url: string) => /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url)?.[1] ?? url;

/** whether the server has granted this connection a kind of media */
function canPublishSource(room: Room, source: Track.Source): boolean {
  const permissions = room.localParticipant.permissions;
  if (permissions?.canPublish !== true) return false;
  const sources = permissions.canPublishSources;
  return !sources?.length || sources.includes(Track.sourceToProto(source));
}

function trackRef(participant: Participant, source: Track.Source): TrackRef | null {
  const publication = participant.getTrackPublication(source);
  if (!publication?.track || publication.isMuted) return null;
  return { participant, publication, source };
}

/** what LiveKit knows of each person; who they are here is worked out from the identity (lib/callPeople) */
function snapshot(room: Room): Omit<CallParticipant, "userId">[] {
  // before the join answers, the local participant has no identity yet
  const everyone: Participant[] = [room.localParticipant, ...room.remoteParticipants.values()].filter(
    (participant) => participant.identity,
  );
  return everyone.map((participant) => ({
    identity: participant.identity,
    name: participant.name || participant.identity,
    isLocal: participant === room.localParticipant,
    isSpeaking: participant.isSpeaking,
    micOn: participant.isMicrophoneEnabled,
    hasEntranceSound: !!participant.attributes[ENTRANCE_SOUND_ATTRIBUTE],
    camera: trackRef(participant, Track.Source.Camera),
    screen: trackRef(participant, Track.Source.ScreenShare),
  }));
}

/** why LiveKit ended the call, in words; the identity is the user's guid, so a second device takes the seat */
function disconnectMessage(reason?: DisconnectReason): string {
  switch (reason) {
    case DisconnectReason.DUPLICATE_IDENTITY:
      return "You joined this call from another device.";
    case DisconnectReason.PARTICIPANT_REMOVED:
      return "You were removed from the call.";
    case DisconnectReason.ROOM_DELETED:
    case DisconnectReason.ROOM_CLOSED:
      return "The call ended.";
    default:
      return "You were disconnected from the call.";
  }
}

/** let other people's audio through, or not, for deafen */
function setIncomingAudio(room: Room, enabled: boolean) {
  room.remoteParticipants.forEach((participant) =>
    participant.audioTrackPublications.forEach((publication) => publication.setEnabled(enabled)),
  );
}

/** Android asks at runtime; iOS asks on first capture. Resolves to what was granted. */
async function requestAndroid(permissions: Permission[]): Promise<Record<string, boolean>> {
  if (Platform.OS !== "android") return Object.fromEntries(permissions.map((permission) => [permission, true]));
  const wanted = permissions.filter(Boolean);
  try {
    const result = await PermissionsAndroid.requestMultiple(wanted);
    return Object.fromEntries(
      wanted.map((permission) => [permission, result[permission] === PermissionsAndroid.RESULTS.GRANTED]),
    );
  } catch {
    return Object.fromEntries(wanted.map((permission) => [permission, false]));
  }
}

const ANDROID_API = Platform.OS === "android" ? Number(Platform.Version) : 0;

/**
 * The voice or video call this device is in, mirroring the web's
 * LivekitContext and LiveKitBridge: one room at a time, owned by an
 * RtcSessionController so a stale join never publishes.
 */
export function CallProvider({ children }: { children: React.ReactNode }) {
  const { user, instanceUrl } = useSession();
  const { socket } = useSocket();
  const { findChannel, servers, userIdByGuid } = useData();
  const { liveUsers } = useLivePresence();
  const { settings } = useDeviceSettings();
  const cameraFacing = settings.cameraFacing;

  const [channelId, setChannelId] = useState<number | null>(null);
  const [channelOverride, setChannelOverride] = useState<IChannel | null>(null);
  const [joiningChannelId, setJoiningChannelId] = useState<number | null>(null);
  const [status, setStatus] = useState<CallStatus>("idle");
  const [error, setError] = useState<CallError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [roomParticipants, setParticipants] = useState<Omit<CallParticipant, "userId">[]>([]);
  // LiveKit names people by GUID; their ids here come from what this account knows of them
  const roster = liveUsers(channelId ?? 0);
  const ownId = user?.id ?? null;
  const participants = useMemo<CallParticipant[]>(
    () =>
      roomParticipants.map((participant) => ({
        ...participant,
        userId: participant.isLocal ? ownId : callUserId(participant.identity, userIdByGuid, roster),
      })),
    [roomParticipants, ownId, userIdByGuid, roster],
  );
  const [micEnabled, setMicEnabled] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [canSpeak, setCanSpeak] = useState(false);
  const [canVideo, setCanVideo] = useState(false);
  const [quality, setQuality] = useState<ConnectionQuality>(ConnectionQuality.Unknown);
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);
  const [outgoingCallChannelId, setOutgoingCallChannelId] = useState<number | null>(null);
  const [temporaryChannelId, setTemporaryChannelId] = useState<number | null>(null);
  const [microphoneGranted, setMicrophoneGranted] = useState(false);
  const [audioSessionActive, setAudioSessionActive] = useState(false);
  // Audio is held until native teardown completes, including failed or cancelled joins.
  const audioSessions = useRef(0);

  useEffect(() => {
    if (outgoingCallChannelId === null) return;
    const timeout = setTimeout(
      () => setOutgoingCallChannelId((current) => (current === outgoingCallChannelId ? null : current)),
      RING_TIMEOUT_MS,
    );
    return () => clearTimeout(timeout);
  }, [outgoingCallChannelId]);

  useEffect(() => {
    if (channelId === outgoingCallChannelId && participants.some((participant) => !participant.isLocal)) {
      setOutgoingCallChannelId(null);
    }
  }, [channelId, outgoingCallChannelId, participants]);

  // read by handlers registered once, and by the session steps
  const channelIdRef = useRef(channelId);
  channelIdRef.current = channelId;
  const roomRef = useRef<Room | null>(null);
  const deafenedRef = useRef(deafened);
  deafenedRef.current = deafened;
  const micEnabledRef = useRef(micEnabled);
  micEnabledRef.current = micEnabled;
  // a call's room is set up from the settings as they are when it starts
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const micBeforeDeafenRef = useRef(false);
  const joinGeneration = useRef(0);
  const sessionGeneration = useRef(0);
  const pendingJoin = useRef<{ channelId: number; promise: Promise<void> } | null>(null);
  const voiceStatePublisher = useRef<VoiceStatePublisher | null>(null);
  const audioToggleGeneration = useRef(0);
  const microphoneChanges = useRef(Promise.resolve());
  const publishingMicrophone = useRef<LocalAudioTrack | null>(null);

  // Native microphone changes can finish out of order. A deafen must wait for
  // an earlier enable and leave the microphone closed when both have settled.
  const changeMicrophone = useCallback((target: Room, enabled: boolean) => {
    const change = microphoneChanges.current
      .catch(() => undefined)
      .then(async () => {
        if (roomRef.current !== target) return;
        await target.localParticipant.setMicrophoneEnabled(enabled && !deafenedRef.current);
        if (deafenedRef.current && target.localParticipant.isMicrophoneEnabled) {
          await target.localParticipant.setMicrophoneEnabled(false);
        }
      });
    microphoneChanges.current = change;
    return change;
  }, []);

  const controller = useMemo(
    () =>
      new RtcSessionController<Room, LocalAudioTrack>(
        (session) => {
          roomRef.current = session;
          setRoom(session);
        },
        (caught) => {
          if (isAbort(caught)) return;
          const failedChannelId = channelIdRef.current;
          console.warn("call failed", caught);
          channelIdRef.current = null;
          setChannelId(null);
          setOutgoingCallChannelId(null);
          setStatus("idle");
          if (failedChannelId !== null) {
            // a moderator's move into the channel lapses with the call, as on the web
            void api.live.releaseTemporaryAccess(failedChannelId).catch(() => undefined);
            setError({
              channelId: failedChannelId,
              code: "connection_failed",
              message: caught instanceof Error ? caught.message : "The call couldn't connect.",
            });
          }
        },
      ),
    [],
  );

  const createSession = useCallback(
    (response: ILivekitTokenResponse, publishMicrophone: boolean): RtcSession<Room, LocalAudioTrack> => {
      const generation = ++sessionGeneration.current;
      const current = () => generation === sessionGeneration.current;

      // every room is encrypted when the instance turns encryption on; the key is shared by the call
      const keyProvider = response.encryptionKey ? new RNKeyProvider({ sharedKey: true }) : null;
      const { cameraFacing: facingMode, cameraQuality, startOnSpeaker, noiseSuppression } = settingsRef.current;
      let holdsAudio = false;
      let preparation = Promise.resolve();
      const room = new Room({
        // Android's native WebRTC uses the deferred-offer handshake. Keep its
        // permission-gated join on LiveKit's established dual-peer transport.
        singlePeerConnection: Platform.OS !== "android",
        adaptiveStream: true,
        dynacast: true,
        encryption: keyProvider ? { e2eeManager: new RNE2EEManager(keyProvider) } : undefined,
        videoCaptureDefaults: { facingMode, resolution: VideoPresets[cameraQuality].resolution },
        publishDefaults: {
          videoEncoding: { maxBitrate: DEFAULT_CAMERA_MAX_KBPS * 1000, maxFramerate: 30 },
          simulcast: true,
        },
      });
      // nobody's voice is let through before this phone can decrypt it: until then it would play as noise
      const audioHold = keyProvider ? holdEncryptedAudio(room, () => deafenedRef.current) : null;

      const setUp = async (signal: AbortSignal) => {
        // Notification audio must finish changing the phone's mode before voice
        // takes over. A React effect runs too late to protect this boundary.
        holdsAudio = true;
        setAudioSessionActive(++audioSessions.current > 0);
        await appAudio.beginCall();
        if (signal.aborted) return;
        // a headset wins either way; without one, the loudspeaker or the earpiece as chosen
        await AudioSession.configureAudio({
          android: {
            preferredOutputList: startOnSpeaker
              ? ["bluetooth", "headset", "speaker", "earpiece"]
              : ["bluetooth", "headset", "earpiece", "speaker"],
            audioTypeOptions: AndroidAudioTypePresets.communication,
          },
          ios: { defaultOutput: startOnSpeaker ? "speaker" : "earpiece" },
        });
        if (signal.aborted) return;
        await AudioSession.startAudioSession();
        if (signal.aborted) return;
        if (current()) setSpeakerOn(startOnSpeaker);
        if (keyProvider && response.encryptionKey) {
          await keyProvider.setSharedKey(response.encryptionKey);
          if (signal.aborted) return;
          await room.setE2EEEnabled(true);
        }
      };

      return {
        value: room,
        prepare: (signal) => {
          preparation = withTimeout(
            setUp(signal),
            PREPARE_TIMEOUT_MS,
            "The call couldn't be set up on this phone. Rejoin the channel to try again.",
          );
          return preparation;
        },
        connect: async () => {
          if (current()) setStatus("connecting");
          // Android release builds refuse cleartext, so a ws:// address fails however reachable it is
          if (Platform.OS === "android" && !__DEV__ && response.serverUrl.startsWith("ws://")) {
            throw new Error(
              `This server's voice address (${hostOf(response.serverUrl)}) isn't encrypted, so the app can't connect to it. ` +
                "An instance admin needs to set LIVEKIT_PUBLIC_URL to a wss:// address.",
            );
          }
          await withTimeout(
            room.connect(response.serverUrl, response.participantToken),
            CONNECT_TIMEOUT_MS,
            `Couldn't reach the voice server at ${hostOf(response.serverUrl)}. Check this phone can reach it, then rejoin.`,
          );
        },
        authorize: async (signal) => {
          if (current()) setStatus("authorizing");
          await waitForVoiceAuthorization(room, signal);
          if (current()) setStatus("connected");
        },
        captureMicrophone: async () => {
          if (!publishMicrophone || !canPublishSource(room, Track.Source.Microphone)) return null;
          try {
            const track = await createLocalAudioTrack({
              echoCancellation: true,
              noiseSuppression,
              autoGainControl: true,
            });
            // Capture may finish after the user deafens while joining.
            if (deafenedRef.current) await track.mute();
            return track;
          } catch (caught) {
            // a refused microphone leaves you listening rather than out of the call
            console.warn("microphone capture failed", caught);
            if (current()) setNotice("Your microphone couldn't be opened, so you're listening only.");
            return null;
          }
        },
        publishMicrophone: async (track) => {
          publishingMicrophone.current = track;
          try {
            if (deafenedRef.current) await track.mute();
            return await room.localParticipant.publishTrack(track);
          } finally {
            if (publishingMicrophone.current === track) publishingMicrophone.current = null;
          }
        },
        // never rejects: a teardown error would reach onError while the next call is starting;
        // and never hangs, since the next call waits for it
        disconnect: () => {
          audioHold?.stop();
          return withTimeout(room.disconnect(), DISCONNECT_TIMEOUT_MS, "Leaving the room timed out").catch((caught) =>
            console.warn("couldn't leave the room cleanly", caught),
          );
        },
        dispose: async () => {
          await preparation.catch(() => undefined);
          if (!holdsAudio) return;
          holdsAudio = false;
          try {
            await stopCallAudioSession();
          } catch (caught) {
            console.warn("couldn't release call audio", caught);
          } finally {
            appAudio.endCall();
            setAudioSessionActive(--audioSessions.current > 0);
          }
        },
      };
    },
    [],
  );

  const join = useCallback(
    (targetId: number, hint?: IChannel | null): Promise<void> => {
      setOutgoingCallChannelId((current) => (current === targetId ? current : null));
      if (pendingJoin.current?.channelId === targetId) return pendingJoin.current.promise;
      if (!pendingJoin.current && channelIdRef.current === targetId && roomRef.current) return Promise.resolve();

      const generation = ++joinGeneration.current;
      // a switch keeps you muted if you were; a fresh join starts unmuted
      const wantMicrophone = channelIdRef.current !== null ? micEnabledRef.current : true;

      const promise = (async () => {
        setJoiningChannelId(targetId);
        setError(null);
        setNotice(null);
        try {
          const granted = await requestAndroid(
            [
              PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
              ANDROID_API >= 31 ? PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT : null,
              // for the ongoing call notification
              ANDROID_API >= 33 ? PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS : null,
            ].filter((permission) => permission !== null),
          );
          const microphone = granted[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] !== false;
          if (generation !== joinGeneration.current) return;

          const response = await api.live.getLivekitToken(targetId);
          if (generation !== joinGeneration.current) return;

          const previous = channelIdRef.current;
          if (previous !== null && previous !== targetId) {
            void api.live.releaseTemporaryAccess(previous).catch(() => undefined);
          }
          channelIdRef.current = targetId;
          // The outgoing-answer effect must never see the old room's peers
          // alongside the new channel while the controller tears that room down.
          setParticipants([]);
          setChannelId(targetId);
          setChannelOverride(hint ?? null);
          setMicrophoneGranted(microphone);
          setStatus("connecting");
          if (!microphone) setNotice("Microphone access is off, so you're listening only.");
          void controller.start(() => createSession(response, wantMicrophone && microphone));
        } catch (caught) {
          if (generation !== joinGeneration.current) return;
          if (channelIdRef.current !== targetId) void api.live.releaseTemporaryAccess(targetId).catch(() => undefined);
          const { code, message } = toApiErrorResponse(caught, "internal_server_error", "Couldn't join the call");
          setError({ channelId: targetId, code, message: message || "Couldn't join the call" });
          setOutgoingCallChannelId((current) => (current === targetId ? null : current));
        } finally {
          if (generation === joinGeneration.current) {
            pendingJoin.current = null;
            setJoiningChannelId(null);
          }
        }
      })();
      pendingJoin.current = { channelId: targetId, promise };
      return promise;
    },
    [controller, createSession],
  );

  const leave = useCallback(() => {
    joinGeneration.current++;
    sessionGeneration.current++;
    audioToggleGeneration.current++;
    pendingJoin.current = null;
    const id = channelIdRef.current;
    if (id !== null) void api.live.releaseTemporaryAccess(id).catch(() => undefined);
    channelIdRef.current = null;
    setChannelId(null);
    setOutgoingCallChannelId(null);
    setChannelOverride(null);
    setJoiningChannelId(null);
    setStatus("idle");
    setNotice(null);
    deafenedRef.current = false;
    setDeafened(false);
    setTemporaryChannelId(null);
    controller.stop();
  }, [controller]);

  // the room's own state, followed as LiveKit reports it
  useEffect(() => {
    if (!room) {
      setParticipants([]);
      setMicEnabled(false);
      setCameraEnabled(false);
      setCanSpeak(false);
      setCanVideo(false);
      setQuality(ConnectionQuality.Unknown);
      return;
    }

    const update = () => {
      setParticipants(snapshot(room));
      setMicEnabled(room.localParticipant.isMicrophoneEnabled);
      setCameraEnabled(room.localParticipant.isCameraEnabled);
      setCanSpeak(canPublishSource(room, Track.Source.Microphone));
      setCanVideo(canPublishSource(room, Track.Source.Camera));
      setQuality(room.localParticipant.connectionQuality);
    };

    // anyone who starts talking while you're deafened stays unheard
    const subscribed = (track: RemoteTrack, publication: RemoteTrackPublication) => {
      if (deafenedRef.current && track.kind === Track.Kind.Audio) publication.setEnabled(false);
      update();
    };
    let joined = room.state === ConnectionState.Connected;
    const stateChanged = (state: ConnectionState) => {
      if (state === ConnectionState.Reconnecting || state === ConnectionState.SignalReconnecting) {
        setStatus("reconnecting");
      } else if (state === ConnectionState.Connected) {
        joined = true;
        setStatus((previous) => (previous === "reconnecting" ? "connected" : previous));
      }
    };
    // a leave or switch disconnects too, but by then this room is no longer the current one.
    // A join that never got in also disconnects, just before its connect fails: the controller
    // reports that one, with LiveKit's reason rather than a bare "disconnected".
    const disconnected = (reason?: DisconnectReason) => {
      if (roomRef.current !== room || !joined) return;
      console.warn("call disconnected", reason !== undefined ? DisconnectReason[reason] : "no reason given");
      const endedChannelId = channelIdRef.current;
      leave();
      if (endedChannelId !== null) {
        setError({ channelId: endedChannelId, code: "disconnected", message: disconnectMessage(reason) });
      }
    };
    const encryptionFailed = () => setNotice("Some encrypted media couldn't be decrypted on this device.");

    ROOM_EVENTS.forEach((event) => room.on(event, update));
    room.on(RoomEvent.TrackSubscribed, subscribed);
    room.on(RoomEvent.ConnectionStateChanged, stateChanged);
    room.on(RoomEvent.Disconnected, disconnected);
    room.on(RoomEvent.EncryptionError, encryptionFailed);
    update();

    return () => {
      ROOM_EVENTS.forEach((event) => room.off(event, update));
      room.off(RoomEvent.TrackSubscribed, subscribed);
      room.off(RoomEvent.ConnectionStateChanged, stateChanged);
      room.off(RoomEvent.Disconnected, disconnected);
      room.off(RoomEvent.EncryptionError, encryptionFailed);
    };
  }, [room, leave]);

  const connectedVoiceRoom = status === "connected" ? room : null;
  const participantSid = connectedVoiceRoom?.localParticipant.sid;
  useEffect(() => {
    if (!connectedVoiceRoom || channelId === null || !participantSid) return;
    const publisher = new VoiceStatePublisher(async (state) => {
      await api.live.setVoiceState(channelId, { ...state, participantSid });
    });
    voiceStatePublisher.current = publisher;
    publisher.update({
      isMuted: deafenedRef.current || !connectedVoiceRoom.localParticipant.isMicrophoneEnabled,
      isDeaf: deafenedRef.current,
    });
    const off = socket.on("connect", () => publisher.republish());
    return () => {
      off();
      publisher.stop();
      if (voiceStatePublisher.current === publisher) voiceStatePublisher.current = null;
    };
  }, [connectedVoiceRoom, channelId, participantSid, socket]);

  useEffect(() => {
    voiceStatePublisher.current?.update({ isMuted: deafened || !micEnabled, isDeaf: deafened });
  }, [micEnabled, deafened]);

  const toggleMic = useCallback(async () => {
    const current = roomRef.current;
    if (!current) return;
    const generation = ++audioToggleGeneration.current;
    const enabling = !current.localParticipant.isMicrophoneEnabled;
    if (enabling) {
      if (!canPublishSource(current, Track.Source.Microphone)) {
        setNotice("You can't speak in this channel.");
        return;
      }
      const granted = await requestAndroid([PermissionsAndroid.PERMISSIONS.RECORD_AUDIO]);
      if (generation !== audioToggleGeneration.current || roomRef.current !== current) return;
      if (granted[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] === false) {
        setNotice("Allow microphone access in Settings to talk.");
        return;
      }
      setMicrophoneGranted(true);
      // talking means hearing again
      if (deafenedRef.current) {
        deafenedRef.current = false;
        setIncomingAudio(current, true);
        setDeafened(false);
      }
    }
    try {
      await changeMicrophone(current, enabling);
      if (roomRef.current !== current) return;
      setNotice(null);
    } catch (caught) {
      console.warn("microphone toggle failed", caught);
      setNotice("Your microphone couldn't be opened.");
    }
    if (roomRef.current === current) setMicEnabled(current.localParticipant.isMicrophoneEnabled);
  }, [changeMicrophone]);

  const toggleDeafen = useCallback(async () => {
    const current = roomRef.current;
    audioToggleGeneration.current++;
    const next = !deafenedRef.current;
    setDeafened(next);
    deafenedRef.current = next;
    if (!current) return;
    // Stop incoming audio and the microphone; shared presence reports both states.
    setIncomingAudio(current, !next);
    try {
      if (next) {
        micBeforeDeafenRef.current = current.localParticipant.isMicrophoneEnabled;
        // An initial publication may not yet appear on localParticipant.
        await Promise.all([changeMicrophone(current, false), publishingMicrophone.current?.mute()]);
      } else if (micBeforeDeafenRef.current) {
        await changeMicrophone(current, true);
      }
    } catch (caught) {
      console.warn("deafen couldn't change the microphone", caught);
    }
    if (roomRef.current === current) setMicEnabled(current.localParticipant.isMicrophoneEnabled);
  }, [changeMicrophone]);

  const toggleCamera = useCallback(async () => {
    const current = roomRef.current;
    if (!current) return;
    const enabling = !current.localParticipant.isCameraEnabled;
    if (enabling) {
      if (!canPublishSource(current, Track.Source.Camera)) {
        setNotice("You can't turn on your camera in this channel.");
        return;
      }
      const granted = await requestAndroid([PermissionsAndroid.PERMISSIONS.CAMERA]);
      if (granted[PermissionsAndroid.PERMISSIONS.CAMERA] === false) {
        setNotice("Allow camera access in Settings to turn your camera on.");
        return;
      }
    }
    try {
      await current.localParticipant.setCameraEnabled(enabling, {
        facingMode: settings.cameraFacing,
        resolution: VideoPresets[settings.cameraQuality].resolution,
      });
    } catch (caught) {
      console.warn("camera toggle failed", caught);
      setNotice("Your camera couldn't be opened.");
    }
    setCameraEnabled(current.localParticipant.isCameraEnabled);
  }, [settings.cameraFacing, settings.cameraQuality]);

  // a lens or size picked in Settings mid-call: the camera that's on switches
  // over, and one that's off is opened afresh with them next time
  useEffect(() => {
    const current = roomRef.current;
    const track = current?.localParticipant.getTrackPublication(Track.Source.Camera)?.track as
      LocalVideoTrack | undefined;
    if (!current || !track) return;
    if (current.localParticipant.isCameraEnabled) {
      track
        .restartTrack({
          facingMode: settings.cameraFacing,
          resolution: VideoPresets[settings.cameraQuality].resolution,
        })
        .catch((caught) => console.warn("couldn't switch the camera", caught));
    } else {
      void current.localParticipant.unpublishTrack(track).catch(() => undefined);
    }
  }, [settings.cameraFacing, settings.cameraQuality]);

  const toggleSpeaker = useCallback(async () => {
    const next = !speakerOn;
    try {
      if (Platform.OS === "ios") {
        await AudioSession.selectAudioOutput(next ? "force_speaker" : "default");
      } else {
        const outputs = await AudioSession.getAudioOutputs();
        const quiet = ["bluetooth", "headset", "earpiece"].find((output) => outputs.includes(output)) ?? "earpiece";
        await AudioSession.selectAudioOutput(next ? "speaker" : quiet);
      }
      setSpeakerOn(next);
    } catch (caught) {
      console.warn("couldn't change the audio output", caught);
    }
  }, [speakerOn]);

  // signing out ends the call
  useEffect(() => {
    if (!user && channelIdRef.current !== null) leave();
  }, [user, leave]);

  // ---- what moderators do to this call, as the web's VoiceMoveBridge ----
  const latest = useRef({ join, leave });
  latest.current = { join, leave };
  const moving = useRef(false);

  useEffect(() => {
    const unsubscribe = [
      socket.on(
        SocketEventType.VOICE_MOVE_REQUESTED,
        (event: { sourceChannelId?: number; channelId?: number; temporary?: boolean; channel?: IChannel }) => {
          const target = Number(event?.channelId);
          // only the device actually in the source call follows
          if (
            moving.current ||
            channelIdRef.current !== event?.sourceChannelId ||
            !Number.isSafeInteger(target) ||
            target <= 0 ||
            target === event.sourceChannelId
          ) {
            return;
          }
          moving.current = true;
          setTemporaryChannelId(event.temporary ? target : null);
          void latest.current.join(target, event.channel ?? null).finally(() => {
            moving.current = false;
          });
        },
      ),
      socket.on(
        SocketEventType.VOICE_DISCONNECTED,
        (event: { channelId?: number; reason?: IVoiceDisconnectReason }) => {
          if (channelIdRef.current !== event?.channelId) return;
          latest.current.leave();
          setError({
            channelId: event.channelId,
            code: "voice_disconnected",
            // a person is in one call at a time: joining on another device ends this one
            message:
              event.reason === VoiceDisconnectReason.JOINED_ELSEWHERE
                ? "You joined a call on another device, so this one ended."
                : "A moderator disconnected you from the call.",
          });
        },
      ),
      socket.on(SocketEventType.VOICE_ACCESS_REVOKED, (event: { channelId?: number }) => {
        setTemporaryChannelId((current) => (current === event?.channelId ? null : current));
      }),
    ];
    return () => unsubscribe.forEach((off) => off());
  }, [socket]);

  // keep a moved-into channel's temporary access alive only while still in it
  useEffect(() => {
    if (status !== "connected" || temporaryChannelId === null || channelId !== temporaryChannelId) return;
    const timer = setInterval(
      () => void api.live.getChannelLiveData(temporaryChannelId).catch(() => undefined),
      TEMPORARY_ACCESS_KEEPALIVE_MS,
    );
    return () => clearInterval(timer);
  }, [status, channelId, temporaryChannelId]);

  // ---- incoming calls, as the web's IncomingCallBridge ----
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ringingRef = useRef<number | null>(null);
  const ringStartedAt = useRef<number | undefined>(undefined);

  const stopRing = useCallback(
    (ringingChannelId?: number, outcome: Exclude<CallOutcome, "ringing"> = "missed") => {
      if (ringingChannelId !== undefined && ringingRef.current !== ringingChannelId) return;
      const stoppedChannelId = ringingRef.current;
      if (stoppedChannelId && instanceUrl && user) {
        void finishIncomingCall(
          { instanceUrl, userId: user.id },
          stoppedChannelId,
          outcome,
          ringStartedAt.current,
        ).catch(() => undefined);
        void dismissPushNotifications(
          (target) =>
            target.type === "incoming_call" &&
            target.channelId === stoppedChannelId &&
            target.userId === user.id &&
            target.instanceUrl === instanceUrl,
        ).catch(() => undefined);
      }
      ringingRef.current = null;
      ringStartedAt.current = undefined;
      if (ringTimer.current) clearTimeout(ringTimer.current);
      ringTimer.current = null;
      Vibration.cancel();
      setIncomingCall(null);
    },
    [instanceUrl, user?.id],
  );

  useEffect(() => stopRing, [stopRing]);
  useEffect(() => {
    if (user?.activeStatus === "dnd") stopRing();
  }, [user?.activeStatus, stopRing]);

  // answering by any means, including walking into the call, stops the ring
  useEffect(() => {
    if (channelId !== null) {
      stopRing(channelId, "answered");
      if (instanceUrl && user)
        void finishIncomingCall({ instanceUrl, userId: user.id }, channelId, "answered").catch(() => undefined);
    }
  }, [channelId, stopRing]);

  useEffect(() => {
    if (!user) return;
    const unsubscribe = [
      socket.on(
        SocketEventType.CHANNEL_CALL_RINGING,
        (data: { channelId?: number; startedAt?: number; caller?: { id: number; username: string } }) => {
          const ringingChannelId = Number(data?.channelId);
          const caller = data?.caller;
          if (!ringingChannelId || !caller?.id || caller.id === user.id) return;
          // already in it, so this is someone else joining rather than a call to answer
          if (channelIdRef.current === ringingChannelId || ringingRef.current === ringingChannelId) return;

          const startedAt =
            typeof data.startedAt === "number" && Number.isFinite(data.startedAt) && data.startedAt > 0
              ? Math.min(data.startedAt, Date.now())
              : Date.now();
          const remaining = RING_TIMEOUT_MS - (Date.now() - startedAt);
          if (remaining <= 0 || areNotificationsSuppressed()) {
            if (instanceUrl)
              void recordIncomingCall(
                { instanceUrl, userId: user.id },
                {
                  channelId: ringingChannelId,
                  callerName: caller.username,
                  startedAt,
                  outcome: "missed",
                },
              ).catch(() => undefined);
            return;
          }

          stopRing();
          ringingRef.current = ringingChannelId;
          ringStartedAt.current = startedAt;
          if (instanceUrl)
            void recordIncomingCall(
              { instanceUrl, userId: user.id },
              {
                channelId: ringingChannelId,
                callerName: caller.username,
                outcome: "ringing",
                startedAt,
              },
            ).catch(() => undefined);
          setIncomingCall({ channelId: ringingChannelId, caller });
          Vibration.vibrate(RING_PATTERN, true);
          ringTimer.current = setTimeout(() => stopRing(ringingChannelId), remaining);
        },
      ),
      socket.on(SocketEventType.CHANNEL_CALL_CANCELLED, (data: { channelId?: number }) =>
        stopRing(Number(data?.channelId)),
      ),
      socket.on(SocketEventType.CHANNEL_ROOM_FINISHED, (data: { channelId?: number }) =>
        stopRing(Number(data?.channelId)),
      ),
      // answered on another of this account's devices
      socket.on(SocketEventType.CHANNEL_PARTICIPANT_JOINED, (data: { channelId?: number; user?: { id?: number } }) => {
        if (Number(data?.user?.id) === user.id) {
          stopRing(Number(data?.channelId), "answered");
          if (instanceUrl)
            void finishIncomingCall({ instanceUrl, userId: user.id }, Number(data?.channelId), "answered").catch(
              () => undefined,
            );
        }
      }),
    ];
    return () => unsubscribe.forEach((off) => off());
  }, [socket, user, stopRing]);

  const startCall = useCallback(
    (targetId: number) => {
      const alreadyAnswered = channelIdRef.current === targetId && (roomRef.current?.remoteParticipants.size ?? 0) > 0;
      if (findChannel(targetId)?.type === ChannelType.PRIVATE) {
        setOutgoingCallChannelId(alreadyAnswered ? null : targetId);
      }
      void join(targetId);
      if (navigationRef.isReady()) navigationRef.navigate("VoiceStage", { channelId: targetId });
    },
    [findChannel, join],
  );

  const acceptCall = useCallback(() => {
    const call = incomingCall;
    stopRing(undefined, "answered");
    if (call) {
      void join(call.channelId);
    }
  }, [incomingCall, stopRing, join]);

  const declineCall = useCallback(() => stopRing(undefined, "declined"), [stopRing]);

  // ---- the call's channel, and the notification that holds it open ----
  const channel = useMemo(() => {
    if (channelId === null) return null;
    return findChannel(channelId) ?? (channelOverride?.id === channelId ? channelOverride : null);
  }, [channelId, channelOverride, findChannel]);

  const serviceText = useMemo(() => {
    if (!channel) return "Voice connected";
    if (channel.type === ChannelType.PRIVATE) return privateChannelName(channel, user?.id ?? null);
    const server = servers.find((entry) => entry.id === channel.serverId);
    return `${channel.name ?? "voice"}${server ? ` · ${server.name}` : ""}`;
  }, [channel, servers, user?.id]);

  useEffect(() => {
    if (channelId === null) {
      stopCallService();
      return;
    }
    startCallService("In a call", serviceText, { microphone: microphoneGranted, camera: cameraEnabled });
  }, [channelId, serviceText, microphoneGranted, cameraEnabled]);

  useEffect(() => stopCallService, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

  const value = useMemo<CallValue>(
    () => ({
      channelId,
      channel,
      joiningChannelId,
      status,
      error,
      notice,
      room,
      audioSessionActive,
      participants,
      micEnabled,
      cameraEnabled,
      deafened,
      speakerOn,
      cameraFacing,
      canSpeak,
      canVideo,
      quality,
      incomingCall,
      outgoingCallChannelId,
      join,
      leave,
      toggleMic,
      toggleCamera,
      toggleDeafen,
      toggleSpeaker,
      startCall,
      acceptCall,
      declineCall,
      dismissNotice,
    }),
    [
      channelId,
      channel,
      joiningChannelId,
      status,
      error,
      notice,
      room,
      audioSessionActive,
      participants,
      micEnabled,
      cameraEnabled,
      deafened,
      speakerOn,
      cameraFacing,
      canSpeak,
      canVideo,
      quality,
      incomingCall,
      outgoingCallChannelId,
      join,
      leave,
      toggleMic,
      toggleCamera,
      toggleDeafen,
      toggleSpeaker,
      startCall,
      acceptCall,
      declineCall,
      dismissNotice,
    ],
  );

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}

export function useCall(): CallValue {
  const context = useContext(CallContext);
  if (!context) throw new Error("useCall must be used within CallProvider");
  return context;
}
