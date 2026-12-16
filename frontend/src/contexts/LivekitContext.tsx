import React, { createContext, useContext, useState, ReactNode, useCallback, useRef, useEffect, useMemo } from "react";

// types only: livekit itself loads with the first call (lib/voice/loadEngine), not with the app
import type {
  LocalParticipant,
  Room,
  LocalAudioTrack,
  LocalVideoTrack,
  TrackPublishOptions,
  VideoEncoding,
} from "livekit-client";

import { api, toApiErrorResponse, type IStreamingLimits } from "@refract-chat/sdk";
import { toast } from "sonner";

import { startAppAudio, type AppAudioCapture } from "../lib/appAudio";
import { appAudio } from "../lib/audio";
import { desktopShareDraft, nextShareAudio, SCREEN_SHARE_BITRATES, SCREEN_SHARE_DIMENSIONS } from "../lib/screenShare";
import { electronAPI } from "../lib/electron";
import type { ScreenSource } from "../lib/screenCapture";
import { loadVoiceEngine, voiceEngine } from "../lib/voice/loadEngine";
import { TrackSource } from "../lib/voice/sources";
import {
  codecLabel,
  encodableCodecs,
  normalizeScreenShareCodec,
  shareCodec,
  type PublishCodec,
  type ScreenShareCodec,
} from "../lib/screenShareCodec";
import { callVolumePercent, normalizeCallLevels } from "../lib/callVolume";
import { RtcTrackCapture } from "../lib/rtcTrackCapture";
import { callContentFocus } from "../lib/callContentFocus";
import { VoiceServerBlockedError, reloadForVoiceServer } from "../lib/voiceServerPolicy";
import { samePreferenceValue } from "../lib/preferenceValues";
import {
  DEFAULT_VOICE_INPUT_SETTINGS,
  createMicTrack,
  currentVoiceAudioContext,
  micCaptureOptions,
  normalizeVoiceInput,
  type VoiceInputSettings,
} from "../lib/micPipeline";
import { microphoneFailureMessage } from "../lib/microphoneFailure";
import { useInstanceConfig } from "../hooks/useInstanceConfig";
import { useLiveChannel } from "../hooks/useLiveChannels";
import { liveChannelStore } from "../lib/stores/liveChannelStore";
import { usePreferences } from "./PreferencesContext";
import { useAuth } from "./AuthContext";
import { reportFailure } from "../lib/reportFailure";

const UPDATE_VOICE_KEY = "update_voice_resume";
const UPDATE_VOICE_MAX_AGE = 30 * 60 * 1000;

/**
 * The noise suppression mode, input mode, sensitivity and push to talk key
 * come from VoiceInputSettings; lib/micPipeline turns them into the
 * microphone's capture constraints and processing.
 */
export interface AudioQualitySettings extends VoiceInputSettings {
  // audio capture settings
  channelCount: 1 | 2;
  echoCancellation: boolean;
  autoGainControl: boolean;

  // publish settings
  audioBitrate?: number;
  dtx: boolean; // discontinuous transmission
  red: boolean; // redundant encoding

  /**
   * Global call levels, 0–100 percent where 100 is untouched. Individual remote
   * microphone and stream volumes can be boosted separately up to 400%.
   *
   * `inputVolume` is applied to your microphone before it is published, by the
   * gain stage of MicProcessor - the browser gives no way to set a capture
   * level, so anything other than 100 has to be mixed.
   *
   * `outputVolume` scales every remote participant at once and is applied by
   * ParticipantVolumeBridge on top of whatever each person is set to
   * individually, so turning the call down does not lose those adjustments.
   *
   * `voiceVolume` and `streamVolume` are the per-kind levels under the output
   * one: everyone's voices, and every shared screen's audio. They are
   * independent of each other, so a loud stream can be turned down without
   * losing the people talking over it.
   *
   * They live here rather than in their own state because this object is
   * already the thing persisted to `livekitAudioConfig`.
   */
  inputVolume: number;
  outputVolume: number;
  voiceVolume: number;
  streamVolume: number;
}

/** the range the level sliders offer, in percent */
export { MIN_CALL_VOLUME, MAX_CALL_VOLUME } from "../lib/callVolume";

export type QualityPreset = "720p" | "1080p" | "1440p";
export type FrameRatePreset = 30 | 60;

export interface VideoQualitySettings {
  // video capture settings (width max only, height based on content)
  quality: QualityPreset;
  frameRate: number;

  // publish settings
  videoBitrate?: number;
}

export interface ScreenShareQualitySettings {
  // screen share video settings; the bitrate follows from these, see SCREEN_SHARE_BITRATES
  quality: QualityPreset;
  frameRate: FrameRatePreset;
  // what the picture is encoded with; "auto" picks by this device's encoders (lib/screenShareCodec)
  codec: ScreenShareCodec;

  // screen share audio settings
  audioEnabled: boolean;
  audioBitrate?: number;
}

interface ParticipantInfo {
  sid: string;
  identity: string;
  name?: string;
  isLocal: boolean;
  isSpeaking: boolean;
  isMicrophoneEnabled: boolean;
  hasCamera: boolean;
  hasScreenShare: boolean;
  hasScreenAudio: boolean;
  isSoundboardPlaying?: boolean;
  isEntranceSoundPlaying?: boolean;
  hasEntranceSound?: boolean;
}

/** the same people showing the same things; every field is a plain value */
function sameParticipants(a: ParticipantInfo[], b: ParticipantInfo[]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((participant, index) => {
    const other = b[index];
    const keys = Object.keys(participant) as (keyof ParticipantInfo)[];
    return keys.length === Object.keys(other).length && keys.every((key) => participant[key] === other[key]);
  });
}

interface RequestedStream {
  channelId: number;
  identity: string;
  requestId: number;
}

interface LivekitContextType {
  // connection & token
  livekitToken: string | null;
  initialMicrophoneEnabled: boolean;
  serverUrl: string | null;
  encryptionKey: string | null;
  isLoading: boolean;
  error: string | null;
  /**
   * The API's error code when joining failed, e.g. "insufficient_permissions"
   * when the member may not connect. Null for a failure of the connection
   * itself, which trying again might fix.
   */
  errorCode: string | null;
  /** which channel the failed join was for */
  errorChannelId: number | null;

  // room state
  roomName: string | null;
  connectionState: string;
  participants: ParticipantInfo[];
  isConnected: boolean;
  connectedChannelId: number | null; // which channel id we joined (if any)
  /** An explicitly started private call waiting for someone else to answer. */
  outgoingCallChannelId: number | null;
  userLeftChannelId: number | null; // channel the user manually disconnected from (auto-join suppressed)
  requestedStream: RequestedStream | null;
  requestStream: (channelId: number, identity: string) => void;
  clearRequestedStream: (requestId: number) => void;

  // local participant state
  isMicrophoneEnabled: boolean;
  isCameraEnabled: boolean;
  isScreenSharing: boolean;
  isDeafened: boolean;
  localParticipantSid: string | null;
  /** Webcams hidden by this viewer; never disables another participant's camera. */
  hiddenWebcams: Record<number, boolean>;
  setWebcamHidden: (userId: number, hidden: boolean) => void;

  // chosen audio devices; "" means the system default
  audioInputDeviceId: string;
  audioOutputDeviceId: string;

  // quality settings
  audioSettings: AudioQualitySettings;
  videoSettings: VideoQualitySettings;
  screenShareSettings: ScreenShareQualitySettings;

  /** how the microphone publishes: its audio settings under the instance's ceiling */
  microphonePublishOptions: TrackPublishOptions;

  // actions
  joinRTC: (channelId: number) => Promise<void>;
  /** `host`: in a conversation with people elsewhere, the instance to host a new call on (default: this one) */
  startCallRTC: (channelId: number, host?: string) => Promise<void>;
  leaveRTC: () => void;
  toggleMicrophone: () => Promise<void>;
  toggleDeafen: () => void;
  toggleCamera: () => Promise<void>;
  toggleScreenShare: () => Promise<void>;
  /** True only when a new share was captured and published; cancellation is false. */
  startScreenShare: (settings?: Partial<ScreenShareQualitySettings>) => Promise<boolean>;
  stopScreenShare: () => Promise<void>;
  restartScreenShareWithCurrentSource: (settings?: Partial<ScreenShareQualitySettings>) => Promise<void>;
  /** pick another window or screen for the running share, its sound following the new pick */
  switchScreenShareSource: () => Promise<void>;

  /** choose a device, remember it, and switch the call over to it if one is running */
  setAudioDevice: (kind: AudioDeviceKind, deviceId: string) => Promise<void>;
  /** choose a camera, remember it, and switch a camera that is on over to it */
  setCameraDevice: (deviceId: string) => Promise<void>;

  /**
   * How loud each person's shared screen audio plays, in percent, keyed by
   * their livekit identity. Applied by ParticipantVolumeBridge on top of the
   * call-wide output level; someone missing from the map plays at 100.
   */
  streamVolumes: Record<string, number>;
  setStreamVolume: (identity: string, percent: number) => void;

  /**
   * Who is watching each screen share in the call: sharer identity to the
   * identities of the people who have it on screen, in call order. Gathered by
   * StreamViewersBridge; a sharer missing from the map has no viewers.
   */
  streamViewers: Record<string, string[]>;

  // settings updaters
  updateAudioSettings: (settings: Partial<AudioQualitySettings>) => void;
  updateVideoSettings: (settings: Partial<VideoQualitySettings>) => void;
  updateScreenShareSettings: (settings: Partial<ScreenShareQualitySettings>) => void;

  // internal state updaters (used by room bridge)
  _updateRoomState: (state: {
    roomName?: string;
    connectionState?: string;
    participants?: ParticipantInfo[];
    isConnected?: boolean;
    connectedChannelId?: number | null;
  }) => void;

  _updateLocalState: (state: {
    isMicrophoneEnabled?: boolean;
    isCameraEnabled?: boolean;
    isScreenSharing?: boolean;
  }) => void;

  _setLocalParticipant: (participant: LocalParticipant | null) => void;
  _setConnectionError: (error: unknown) => void;
  _setActiveRoom: (room: Room | null) => void;
  _setStreamViewers: (viewers: Record<string, string[]>) => void;
}

export type AudioDeviceKind = "audioinput" | "audiooutput";

// shared with the settings screen, which stored these before calls used them
const DEVICE_STORAGE_KEYS: Record<AudioDeviceKind, string> = {
  audioinput: "chat-app-selected-input-device",
  audiooutput: "chat-app-selected-output-device",
};

// the settings screen's camera pick, kept the same way
const CAMERA_DEVICE_STORAGE_KEY = "chat-app-selected-camera-device";

/** "" for the system default, which older versions stored as "__none" or "default" */
function readStoredDevice(kind: AudioDeviceKind | "videoinput"): string {
  try {
    const value = window.localStorage.getItem(
      kind === "videoinput" ? CAMERA_DEVICE_STORAGE_KEY : DEVICE_STORAGE_KEYS[kind],
    );
    return value && value !== "__none" && value !== "default" ? value : "";
  } catch {
    return "";
  }
}

const STREAM_VOLUME_STORAGE_KEY = "chat-app-stream-volumes";

function readStoredStreamVolumes(): Record<string, number> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STREAM_VOLUME_STORAGE_KEY) || "{}");
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed).map(([identity, percent]) => [identity, callVolumePercent(percent)]),
    );
  } catch {
    return {};
  }
}

const LivekitContext = createContext<LivekitContextType | undefined>(undefined);

export const useLivekit = () => {
  const context = useContext(LivekitContext);
  if (!context) {
    throw new Error("useLivekit must be used within LivekitProvider");
  }
  return context;
};

const DEFAULT_AUDIO_SETTINGS: AudioQualitySettings = {
  ...DEFAULT_VOICE_INPUT_SETTINGS,
  channelCount: 1,
  echoCancellation: true,
  autoGainControl: false,
  audioBitrate: 510000,
  dtx: false,
  red: false,
  inputVolume: 100,
  outputVolume: 100,
  voiceVolume: 100,
  streamVolume: 100,
};

const normalizeAudioSettings = (settings: AudioQualitySettings): AudioQualitySettings =>
  normalizeCallLevels({ ...settings, ...normalizeVoiceInput(settings) });

const DEFAULT_VIDEO_SETTINGS: VideoQualitySettings = {
  quality: "720p",
  frameRate: 30,
  videoBitrate: 3000000,
};

const DEFAULT_SCREEN_AUDIO_BITRATE = 256000;

const DEFAULT_SCREENSHARE_SETTINGS: ScreenShareQualitySettings = {
  quality: "1080p",
  frameRate: 30,
  codec: "auto",
  audioEnabled: true,
  audioBitrate: DEFAULT_SCREEN_AUDIO_BITRATE,
};

function normalizeScreenShareSettings(settings: ScreenShareQualitySettings): ScreenShareQualitySettings {
  return {
    ...settings,
    quality: Object.hasOwn(SCREEN_SHARE_DIMENSIONS, settings.quality) ? settings.quality : "1080p",
    frameRate: settings.frameRate === 60 ? 60 : 30,
    codec: normalizeScreenShareCodec(settings.codec),
  };
}

async function screenSharePublishOptions(
  settings: ScreenShareQualitySettings,
  maxBitrate: number,
): Promise<TrackPublishOptions & { videoCodec: PublishCodec }> {
  const { box, frameRate, codec, encoding, degradationPreference } = screenSharePreset(settings, maxBitrate);
  const { supportsVP9, supportsAV1 } = await loadVoiceEngine();
  const videoCodec = await shareCodec(
    codec,
    { width: box.width, height: box.height, frameRate, bitrate: encoding.maxBitrate },
    encodableCodecs({ vp9: supportsVP9(), av1: supportsAV1() }),
  );
  return {
    name: "screen",
    screenShareEncoding: encoding,
    videoCodec,
    degradationPreference,
  };
}

/** the encoder's low simulcast layer is never given less than this, matching livekit's own floor */
const MIN_LAYER_BITRATE = 150_000;

/**
 * Size, frame rate, codec and encoding for a screen share, held under the
 * instance's ceiling. Stored preferences are loosely typed, so anything
 * unrecognised falls back to the defaults.
 *
 * Under load the encoder gives up what the chosen frame rate says matters
 * less: a 60fps share keeps its smoothness and loses resolution, a 30fps one
 * keeps its sharpness and loses frames (livekit's own default is always the
 * latter). The share also goes ahead of a camera when bandwidth is short.
 */
function screenSharePreset(settings: ScreenShareQualitySettings, maxBitrate: number) {
  const quality = Object.hasOwn(SCREEN_SHARE_DIMENSIONS, settings.quality)
    ? settings.quality
    : DEFAULT_SCREENSHARE_SETTINGS.quality;
  const frameRate: FrameRatePreset = settings.frameRate === 60 ? 60 : 30;
  return {
    box: SCREEN_SHARE_DIMENSIONS[quality],
    frameRate,
    codec: normalizeScreenShareCodec(settings.codec),
    degradationPreference: (frameRate === 60
      ? "maintain-framerate"
      : "maintain-resolution") as RTCDegradationPreference,
    encoding: {
      maxBitrate: Math.min(SCREEN_SHARE_BITRATES[quality][frameRate], maxBitrate),
      maxFramerate: frameRate,
      priority: "high",
    } as VideoEncoding,
  };
}

/** said once a session: the voice server took a share in another codec than the one asked for */
let warnedCodecFallback = false;

/** a chosen bitrate held under the instance's ceiling; with nothing chosen, the ceiling itself */
const capBitrate = (chosen: number | undefined, ceiling: number) => Math.min(chosen ?? ceiling, ceiling);

/** shared screen audio's bitrate, held under the instance's ceiling */
const screenAudioBitrate = (settings: ScreenShareQualitySettings, limits: IStreamingLimits) =>
  capBitrate(settings.audioBitrate ?? DEFAULT_SCREEN_AUDIO_BITRATE, limits.audioMaxBitrate);

/** how a camera publishes, held under the instance's ceiling */
function cameraPublishOptions(settings: VideoQualitySettings, limits: IStreamingLimits): TrackPublishOptions {
  return {
    videoEncoding: {
      maxBitrate: capBitrate(settings.videoBitrate, limits.cameraMaxBitrate),
      maxFramerate: settings.frameRate,
    },
  };
}

/** how a microphone publishes, held under the instance's ceiling */
function microphonePublishOptions(settings: AudioQualitySettings, limits: IStreamingLimits): TrackPublishOptions {
  return {
    audioPreset: { maxBitrate: capBitrate(settings.audioBitrate, limits.audioMaxBitrate) },
    dtx: settings.dtx,
    red: settings.red,
  };
}

/** Set a published audio track's bitrate in place. Audio goes out as a single encoding. */
async function setAudioBitrate(track: LocalAudioTrack | undefined, maxBitrate: number) {
  const sender = track?.sender;
  if (!sender) return;
  const params = sender.getParameters();
  if (!params.encodings?.length) return;
  for (const encoding of params.encodings) encoding.maxBitrate = maxBitrate;
  await sender.setParameters(params);
}

/**
 * Hold a published camera under a new ceiling in place. Its top layer, the
 * last, gets the camera's own bitrate under the ceiling; the smaller simulcast
 * layers only come down if the ceiling is below them, and get their preset
 * back the next time the camera is turned on.
 */
async function retuneCameraEncoder(track: LocalVideoTrack, maxBitrate: number) {
  const sender = track.sender;
  if (!sender) return;
  const params = sender.getParameters();
  if (!params.encodings?.length) return;
  params.encodings.forEach((layer, index) => {
    const isTop = index === params.encodings.length - 1;
    layer.maxBitrate = isTop ? maxBitrate : Math.min(layer.maxBitrate ?? maxBitrate, maxBitrate);
  });
  await sender.setParameters(params);
}

/**
 * Hold a screen capture to the chosen size and frame rate. getDisplayMedia is
 * only given the size as a preference (that is how livekit passes it outside
 * Safari), so the bounds are put on the track itself as maximums, which the
 * browser meets by scaling the source down with its shape kept.
 */
async function constrainScreenCapture(track: MediaStreamTrack, settings: ScreenShareQualitySettings) {
  // size and frame rate do not depend on the bitrate ceiling
  const { box, frameRate } = screenSharePreset(settings, Infinity);
  const { width = 0, height = 0 } = track.getSettings();
  const portrait = height > width;
  const targetWidth = portrait ? box.height : box.width;
  const targetHeight = portrait ? box.width : box.height;
  await track.applyConstraints({
    width: { ideal: targetWidth, max: targetWidth },
    height: { ideal: targetHeight, max: targetHeight },
    frameRate: { ideal: frameRate, max: frameRate },
  });
  track.contentHint = frameRate === 60 ? "motion" : "detail";
}

/**
 * Move a published screen share to a new bitrate and frame rate in place.
 * Republishing would do it too, but viewers would see the stream end and start
 * again. Each simulcast layer keeps its scale and gets a share of the bitrate
 * by area, the same split livekit makes when it publishes.
 */
async function retuneScreenShareEncoder(
  track: LocalVideoTrack,
  settings: ScreenShareQualitySettings,
  maxBitrate: number,
) {
  const sender = track.sender;
  if (!sender) return;
  const { encoding } = screenSharePreset(settings, maxBitrate);
  const params = sender.getParameters();
  if (!params.encodings?.length) return;
  for (const layer of params.encodings) {
    const scale = layer.scaleResolutionDownBy ?? 1;
    layer.maxBitrate = Math.min(
      encoding.maxBitrate,
      Math.max(MIN_LAYER_BITRATE, Math.floor(encoding.maxBitrate / (scale * scale))),
    );
    layer.maxFramerate = encoding.maxFramerate;
  }
  await sender.setParameters(params);
}

function mergeWithDefaults<T extends object>(stored: Record<string, any> | undefined, defaults: T): T {
  if (!stored) return defaults;
  return { ...defaults, ...stored } as T;
}

interface LivekitProviderProps {
  children: ReactNode;
}

export const LivekitProvider: React.FC<LivekitProviderProps> = ({ children }) => {
  const { userId, user: currentUser, isAuthenticated, isLoading: authLoading } = useAuth();
  const { preferences, updatePreferences, isLoaded, version } = usePreferences();
  const { streamingLimits } = useInstanceConfig();

  // livekit state
  const [livekitToken, setLivekitToken] = useState<string | null>(null);
  const [initialMicrophoneEnabled, setInitialMicrophoneEnabled] = useState(true);
  const initialMicrophoneEnabledRef = useRef(initialMicrophoneEnabled);
  initialMicrophoneEnabledRef.current = initialMicrophoneEnabled;
  const [serverUrl, setServerUrl] = useState<string | null>(null);
  const [encryptionKey, setEncryptionKey] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [errorChannelId, setErrorChannelId] = useState<number | null>(null);

  // room state
  const [roomName, setRoomName] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState("disconnected");
  const [participants, setParticipants] = useState<ParticipantInfo[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  const [connectedChannelId, setConnectedChannelId] = useState<number | null>(null);
  const [outgoingCallChannelId, setOutgoingCallChannelId] = useState<number | null>(null);
  const outgoingCall = useLiveChannel(outgoingCallChannelId);

  // Live data and the room both report answers. Either can arrive first.
  useEffect(() => {
    if (outgoingCallChannelId === null) return;
    const answered = outgoingCall?.users?.some(
      (participant: { id: number }) => Number(participant.id) !== Number(currentUser?.id),
    );
    if (
      answered ||
      (connectedChannelId === outgoingCallChannelId && participants.some((participant) => !participant.isLocal))
    ) {
      setOutgoingCallChannelId(null);
    }
  }, [outgoingCallChannelId, outgoingCall, currentUser?.id, connectedChannelId, participants]);

  useEffect(() => {
    if (outgoingCallChannelId === null) return;
    const timeout = setTimeout(
      () => setOutgoingCallChannelId((current) => (current === outgoingCallChannelId ? null : current)),
      45_000,
    );
    return () => clearTimeout(timeout);
  }, [outgoingCallChannelId]);

  useEffect(() => {
    if (outgoingCallChannelId === null || !(preferences.enableCallRinging ?? true)) return;
    appAudio.play("ringback", { loop: true, interrupt: true });
    return () => appAudio.stop("ringback");
  }, [outgoingCallChannelId, preferences.enableCallRinging]);
  const [requestedStream, setRequestedStream] = useState<RequestedStream | null>(null);
  const streamRequestSequence = useRef(0);
  const requestStream = useCallback((channelId: number, identity: string) => {
    callContentFocus.reset();
    setRequestedStream({ channelId, identity, requestId: ++streamRequestSequence.current });
  }, []);
  const clearRequestedStream = useCallback((requestId: number) => {
    setRequestedStream((current) => (current?.requestId === requestId ? null : current));
  }, []);

  const [userLeftChannelId, setUserLeftChannelId] = useState<number | null>(null); // tracks the channel the user explicitly disconnected from, to suppress auto-rejoin

  const connectedChannelIdRef = useRef<number | null>(null); // ref kept in sync so leaveRTC (useCallback with no deps) can read the current value
  useEffect(() => {
    connectedChannelIdRef.current = connectedChannelId;
  }, [connectedChannelId]);

  // local participant state
  const [isMicrophoneEnabled, setIsMicrophoneEnabled] = useState(false);
  const [isCameraEnabled, setIsCameraEnabled] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [isDeafened, setIsDeafened] = useState(false);
  const deafenedRef = useRef(false);
  const microphoneBeforeDeafen = useRef(false);
  const microphoneChange = useRef(0);
  const pendingMicrophoneEnabled = useRef<boolean | null>(null);
  const microphoneQueue = useRef<Promise<void>>(Promise.resolve());
  const [localParticipantSid, setLocalParticipantSid] = useState<string | null>(null);
  const [hiddenWebcams, setHiddenWebcams] = useState<Record<number, boolean>>({});
  const setWebcamHidden = useCallback((userId: number, hidden: boolean) => {
    setHiddenWebcams((current) => ({ ...current, [userId]: hidden }));
  }, []);
  useEffect(() => setHiddenWebcams({}), [connectedChannelId]);

  const [audioInputDeviceId, setAudioInputDeviceId] = useState(() => readStoredDevice("audioinput"));
  const [audioOutputDeviceId, setAudioOutputDeviceId] = useState(() => readStoredDevice("audiooutput"));
  // remembered per sharer in this browser, like the device choice above
  const [streamVolumes, setStreamVolumes] = useState<Record<string, number>>(readStoredStreamVolumes);
  const [streamViewers, _setStreamViewers] = useState<Record<string, string[]>>({});
  // the running room, set by CallRoom (components/LiveKitBridge), so a device change can apply mid-call
  const activeRoomRef = useRef<Room | null>(null);
  const releaseRoomListener = useRef<(() => void) | null>(null);

  // quality settings — initialise from preferences if already available, otherwise defaults.
  const [audioSettings, setAudioState] = useState<AudioQualitySettings>(() =>
    normalizeAudioSettings(mergeWithDefaults(preferences.livekitAudioConfig, DEFAULT_AUDIO_SETTINGS)),
  );

  const [videoSettings, setVideoState] = useState<VideoQualitySettings>(() =>
    mergeWithDefaults(preferences.livekitVideoConfig, DEFAULT_VIDEO_SETTINGS),
  );

  const [screenShareSettings, setScreenShareState] = useState<ScreenShareQualitySettings>(() =>
    normalizeScreenShareSettings(mergeWithDefaults(preferences.livekitScreenshareConfig, DEFAULT_SCREENSHARE_SETTINGS)),
  );

  const audioSettingsRef = useRef(audioSettings);
  const videoSettingsRef = useRef(videoSettings);
  const screenShareSettingsRef = useRef(screenShareSettings);
  const writePreferences = useRef(updatePreferences);
  writePreferences.current = updatePreferences;

  // Only local changes write preferences. Rehydrating a USER_UPDATE must never
  // write its own settings back: the server echoes every write as USER_UPDATE.
  // Stable setters also serve asynchronous call callbacks across account changes.
  const setAudioSettings = useCallback<React.Dispatch<React.SetStateAction<AudioQualitySettings>>>((value) => {
    const previous = audioSettingsRef.current;
    const next = typeof value === "function" ? value(previous) : value;
    if (samePreferenceValue(previous, next)) return;
    audioSettingsRef.current = next;
    setAudioState(next);
    writePreferences.current({ livekitAudioConfig: next });
  }, []);
  const setVideoSettings = useCallback<React.Dispatch<React.SetStateAction<VideoQualitySettings>>>((value) => {
    const previous = videoSettingsRef.current;
    const next = typeof value === "function" ? value(previous) : value;
    if (samePreferenceValue(previous, next)) return;
    videoSettingsRef.current = next;
    setVideoState(next);
    writePreferences.current({ livekitVideoConfig: next });
  }, []);
  const setScreenShareSettings = useCallback<React.Dispatch<React.SetStateAction<ScreenShareQualitySettings>>>(
    (value) => {
      const previous = screenShareSettingsRef.current;
      const next = typeof value === "function" ? value(previous) : value;
      if (samePreferenceValue(previous, next)) return;
      screenShareSettingsRef.current = next;
      setScreenShareState(next);
      writePreferences.current({ livekitScreenshareConfig: next });
    },
    [],
  );

  // Re-sync quality settings on server reload without marking them as edits.
  useEffect(() => {
    if (!isLoaded) return;
    const audio = normalizeAudioSettings(mergeWithDefaults(preferences.livekitAudioConfig, DEFAULT_AUDIO_SETTINGS));
    const video = mergeWithDefaults(preferences.livekitVideoConfig, DEFAULT_VIDEO_SETTINGS);
    const screen = normalizeScreenShareSettings(
      mergeWithDefaults(preferences.livekitScreenshareConfig, DEFAULT_SCREENSHARE_SETTINGS),
    );
    if (!samePreferenceValue(audioSettingsRef.current, audio)) {
      audioSettingsRef.current = audio;
      setAudioState(audio);
    }
    if (!samePreferenceValue(videoSettingsRef.current, video)) {
      videoSettingsRef.current = video;
      setVideoState(video);
    }
    if (!samePreferenceValue(screenShareSettingsRef.current, screen)) {
      screenShareSettingsRef.current = screen;
      setScreenShareState(screen);
    }
  }, [version, isLoaded]);

  const localParticipantRef = useRef<LocalParticipant | null>(null);
  const [microphoneCapture] = useState(() => new RtcTrackCapture<LocalAudioTrack>());
  const [cameraCapture] = useState(() => new RtcTrackCapture<LocalVideoTrack>());
  const videoTrackRef = useRef<LocalVideoTrack | null>(null);
  const screenVideoTrackRef = useRef<LocalVideoTrack | null>(null);
  const screenAudioTrackRef = useRef<LocalAudioTrack | null>(null);
  const screenShareParticipantRef = useRef<LocalParticipant | null>(null);
  const screenShareGeneration = useRef(0);
  const startingScreenShare = useRef(false);
  const applyingScreenShareSettings = useRef(false);
  // the one app whose sound a share carries instead of the system's (desktop app, lib/appAudio)
  const appAudioRef = useRef<{ capture: AppAudioCapture; track: LocalAudioTrack } | null>(null);
  // whether sound was asked for, which a share keeps when the source it lands on has none
  const screenShareAudioWanted = useRef<boolean | null>(null);
  // Deduplicate one destination while allowing a newer selection to supersede it.
  const joinGeneration = useRef(0);
  const pendingJoin = useRef<{ channelId: number; promise: Promise<void> } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      releaseRoomListener.current?.();
      releaseRoomListener.current = null;
      activeRoomRef.current = null;
      microphoneCapture.cancel();
      cameraCapture.cancel();
      videoTrackRef.current?.stop();
    };
  }, []);

  // Deafening is applied by ParticipantVolumeBridge, which sets every remote
  // participant's gain to zero.
  //
  // It used to be done here by walking the document for <audio> elements and
  // muting them. That stopped being the audio path when the room moved to a web
  // audio mix, which per-user volume above 100% requires: livekit mutes those
  // elements itself and plays through a gain node instead. Left in place the
  // walk would also have unmuted them on undeafen, playing every remote track
  // twice.

  const micPublishOptions = useMemo(
    () => microphonePublishOptions(audioSettings, streamingLimits),
    [audioSettings, streamingLimits],
  );

  // An admin changing a ceiling mid-call applies to the streams already going,
  // not just the next ones. Settings are read as they are now; a change to
  // those is applied by whatever made it.
  useEffect(() => {
    const participant = localParticipantRef.current;
    if (!participant) return;
    const microphone = participant.getTrackPublication(TrackSource.Microphone)?.track as LocalAudioTrack | undefined;
    void (async () => {
      try {
        await setAudioBitrate(microphone, capBitrate(audioSettings.audioBitrate, streamingLimits.audioMaxBitrate));
        await setAudioBitrate(
          screenAudioTrackRef.current ?? undefined,
          screenAudioBitrate(screenShareSettings, streamingLimits),
        );
        if (screenVideoTrackRef.current)
          await retuneScreenShareEncoder(
            screenVideoTrackRef.current,
            screenShareSettings,
            streamingLimits.screenShareMaxBitrate,
          );
        if (videoTrackRef.current)
          await retuneCameraEncoder(
            videoTrackRef.current,
            capBitrate(videoSettings.videoBitrate, streamingLimits.cameraMaxBitrate),
          );
      } catch (err) {
        console.error("[livekit] could not apply the instance's streaming limits:", err);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamingLimits]);

  // helper to get max width from quality preset
  const getMaxWidth = (quality: QualityPreset): number => {
    switch (quality) {
      case "720p":
        return 1280;
      case "1080p":
        return 1920;
      case "1440p":
        return 2560;
    }
  };

  const startJoin = (channelId: number, resumeMicrophoneEnabled?: boolean, host?: string): Promise<void> => {
    setOutgoingCallChannelId((current) => (current === channelId ? current : null));
    setRequestedStream((current) => (current?.channelId === channelId ? current : null));
    if (pendingJoin.current?.channelId === channelId) return pendingJoin.current.promise;
    if (
      !pendingJoin.current &&
      connectedChannelIdRef.current === channelId &&
      livekitToken &&
      connectionState !== "disconnected"
    )
      return Promise.resolve();
    const generation = ++joinGeneration.current;
    const microphoneEnabled =
      !deafenedRef.current &&
      (connectedChannelIdRef.current !== null
        ? isConnected
          ? (localParticipantRef.current?.isMicrophoneEnabled ?? isMicrophoneEnabled)
          : initialMicrophoneEnabled
        : (resumeMicrophoneEnabled ?? true));
    const promise = (async () => {
      setIsLoading(true);
      setError(null);
      setErrorCode(null);
      setErrorChannelId(null);
      try {
        // the engine loads beside the token: everything that runs once the room is up uses it
        const [response] = await Promise.all([api.live.getLivekitToken(channelId, { host }), loadVoiceEngine()]);
        if (!mounted.current || generation !== joinGeneration.current) return;
        const previousChannelId = connectedChannelIdRef.current;
        // The old room's teardown must not reset the new token/channel.
        releaseRoomListener.current?.();
        releaseRoomListener.current = null;
        activeRoomRef.current = null;
        microphoneCapture.cancel();
        cameraCapture.cancel();
        if (previousChannelId !== null && previousChannelId !== channelId) {
          void api.live.releaseTemporaryAccess(previousChannelId).catch(() => {});
        }
        setIsConnected(false);
        setConnectionState("connecting");
        setParticipants([]);
        localParticipantRef.current = null;
        setLocalParticipantSid(null);
        setInitialMicrophoneEnabled(microphoneEnabled);
        setLivekitToken(response.participantToken);
        setServerUrl(response.serverUrl);
        setEncryptionKey(response.encryptionKey || null);
        setRoomName(response.roomName || null);
        connectedChannelIdRef.current = channelId;
        setConnectedChannelId(channelId);
        setUserLeftChannelId(null);
      } catch (err) {
        if (!mounted.current || generation !== joinGeneration.current) return;
        if (connectedChannelIdRef.current !== channelId)
          void api.live.releaseTemporaryAccess(channelId).catch(() => {});
        // keep the code: "you may not join" needs a different answer from
        // "the connection failed", which retrying might fix
        const { code, message } = toApiErrorResponse(err, "internal_server_error", "Couldn't join the call");
        setError(message || "Couldn't join the call");
        setErrorCode(code);
        setErrorChannelId(channelId);
        setOutgoingCallChannelId((current) => (current === channelId ? null : current));
        setRequestedStream((current) => (current?.channelId === channelId ? null : current));
      } finally {
        if (mounted.current && generation === joinGeneration.current) {
          pendingJoin.current = null;
          setIsLoading(false);
        }
      }
    })();
    pendingJoin.current = { channelId, promise };
    return promise;
  };

  // the newest closure behind a stable function, so the context value keeps its identity
  const startJoinRef = useRef(startJoin);
  startJoinRef.current = startJoin;
  const joinRTC = useCallback(
    (channelId: number, resumeMicrophoneEnabled?: boolean, host?: string) =>
      startJoinRef.current(channelId, resumeMicrophoneEnabled, host),
    [],
  );

  const startCallRTC = useCallback(
    (channelId: number, host?: string) => {
      const alreadyAnswered =
        liveChannelStore
          .get(channelId)
          ?.users?.some((participant: { id: number }) => Number(participant.id) !== Number(currentUser?.id)) ||
        (connectedChannelId === channelId && participants.some((participant) => !participant.isLocal));
      setOutgoingCallChannelId(alreadyAnswered ? null : channelId);
      return joinRTC(channelId, undefined, host);
    },
    [currentUser?.id, connectedChannelId, participants, joinRTC],
  );

  // A one-shot request to join a call again once the page is back: left by an explicit update
  // restart, and by a reload made to reach a voice server this page could not (see _setConnectionError).
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const saveVoiceResume = useCallback((channelId: number, microphoneEnabled: boolean) => {
    try {
      window.localStorage.removeItem(UPDATE_VOICE_KEY);
      if (userIdRef.current === null) return;
      window.localStorage.setItem(
        UPDATE_VOICE_KEY,
        JSON.stringify({
          channelId,
          userId: userIdRef.current,
          serverUrl: window.localStorage.getItem("server_url"),
          savedAt: Date.now(),
          microphoneEnabled,
          microphoneBeforeDeafen: microphoneBeforeDeafen.current,
          deafened: deafenedRef.current,
        }),
      );
    } catch {
      // Updating, or reloading, remains available if local storage is unavailable.
    }
  }, []);

  useEffect(() => {
    const save = () => {
      try {
        window.localStorage.removeItem(UPDATE_VOICE_KEY);
      } catch {
        // nothing was left to remove
      }
      const channelId = connectedChannelIdRef.current;
      if (!isConnected || channelId === null) return;
      saveVoiceResume(channelId, localParticipantRef.current?.isMicrophoneEnabled ?? isMicrophoneEnabled);
    };
    window.addEventListener("app-update:before-install", save);
    return () => window.removeEventListener("app-update:before-install", save);
  }, [isConnected, isMicrophoneEnabled, saveVoiceResume]);

  useEffect(() => {
    if (authLoading || !isLoaded) return;
    try {
      const raw = window.localStorage.getItem(UPDATE_VOICE_KEY);
      if (!raw) return;
      window.localStorage.removeItem(UPDATE_VOICE_KEY);
      const resume = JSON.parse(raw);
      if (
        !isAuthenticated ||
        resume.userId !== userId ||
        resume.serverUrl !== window.localStorage.getItem("server_url") ||
        !Number.isSafeInteger(resume.channelId) ||
        resume.channelId <= 0 ||
        !Number.isFinite(resume.savedAt) ||
        Date.now() - resume.savedAt < 0 ||
        Date.now() - resume.savedAt > UPDATE_VOICE_MAX_AGE ||
        typeof resume.microphoneEnabled !== "boolean" ||
        typeof resume.deafened !== "boolean" ||
        connectedChannelIdRef.current !== null ||
        pendingJoin.current
      )
        return;
      deafenedRef.current = resume.deafened;
      microphoneBeforeDeafen.current =
        typeof resume.microphoneBeforeDeafen === "boolean" ? resume.microphoneBeforeDeafen : resume.microphoneEnabled;
      setIsDeafened(resume.deafened);
      void joinRTC(resume.channelId, resume.microphoneEnabled);
    } catch {
      // Invalid or unavailable persisted state must not interrupt startup.
    }
  }, [authLoading, isLoaded, isAuthenticated, userId]);

  const resetCall = useCallback((releaseAccess: boolean) => {
    releaseRoomListener.current?.();
    releaseRoomListener.current = null;
    activeRoomRef.current = null;
    microphoneCapture.cancel();
    cameraCapture.cancel();
    screenShareGeneration.current++;
    joinGeneration.current++;
    pendingJoin.current = null;
    setOutgoingCallChannelId(null);
    setRequestedStream(null);
    callContentFocus.reset();
    setIsLoading(false);
    if (releaseAccess && connectedChannelIdRef.current !== null) {
      void api.live.releaseTemporaryAccess(connectedChannelIdRef.current).catch(() => {});
    }
    // A terminal disconnect, including another device taking over, waits for an explicit rejoin.
    setUserLeftChannelId(connectedChannelIdRef.current);
    connectedChannelIdRef.current = null;
    setLivekitToken(null);
    setServerUrl(null);
    setEncryptionKey(null);
    setRoomName(null);
    setConnectionState("disconnected");
    setParticipants([]);
    setIsConnected(false);
    setIsMicrophoneEnabled(false);
    setIsCameraEnabled(false);
    setIsScreenSharing(false);
    deafenedRef.current = false;
    microphoneBeforeDeafen.current = false;
    microphoneChange.current++;
    pendingMicrophoneEnabled.current = null;
    microphoneQueue.current = Promise.resolve();
    setIsDeafened(false);
    setLocalParticipantSid(null);
    localParticipantRef.current = null;
    videoTrackRef.current?.stop();
    videoTrackRef.current = null;
    screenVideoTrackRef.current?.stop();
    screenAudioTrackRef.current?.stop();
    screenVideoTrackRef.current = null;
    screenAudioTrackRef.current = null;
    screenShareParticipantRef.current = null;
    appAudioRef.current?.capture.stop();
    appAudioRef.current = null;
    setConnectedChannelId(null);
    setError(null);
    setErrorCode(null);
    setErrorChannelId(null);
  }, []);

  const leaveRTC = useCallback(() => resetCall(true), [resetCall]);

  const cameraTogglePending = useRef(false);

  const changeMicrophone = useCallback(
    (enabled: boolean) => {
      const participant = localParticipantRef.current;
      if (!participant) return Promise.resolve();
      const generation = ++microphoneChange.current;
      pendingMicrophoneEnabled.current = enabled;
      if (!enabled) microphoneCapture.cancel();
      const current = () =>
        mounted.current &&
        localParticipantRef.current === participant &&
        generation === microphoneChange.current &&
        (!enabled || !deafenedRef.current);

      const apply = async () => {
        if (!current()) return;
        try {
          const context = currentVoiceAudioContext();

          // Joining muted leaves nothing published, so this is the first
          // microphone. It is built with its processor attached before it goes
          // out: setMicrophoneEnabled would publish the raw track first, which
          // under push to talk is a moment of open mic.
          if (enabled && context && !participant.getTrackPublication(TrackSource.Microphone)) {
            const track = await microphoneCapture.publish(
              () => createMicTrack(audioSettings, audioInputDeviceId, context),
              (track) => participant.publishTrack(track, micPublishOptions),
              current,
              (track) => participant.unpublishTrack(track),
            );
            if (track && current()) setIsMicrophoneEnabled(!track.isMuted);
            return;
          }

          await participant.setMicrophoneEnabled(
            enabled,
            micCaptureOptions(audioSettings, audioInputDeviceId, context),
            // only used when this publishes the microphone for the first time
            micPublishOptions,
          );

          if (current()) setIsMicrophoneEnabled(enabled);
        } catch (err) {
          console.error("[livekit] microphone toggle error:", err);
          // the button would otherwise just stay muted, with no hint why
          if (enabled && current()) toast.error(microphoneFailureMessage(err));
        } finally {
          if (generation === microphoneChange.current) pendingMicrophoneEnabled.current = null;
        }
      };
      // Keep a late unmute/capture from overtaking the mute requested by deafen.
      const pending = microphoneQueue.current.then(apply, apply);
      microphoneQueue.current = pending;
      return pending;
    },
    [audioSettings, audioInputDeviceId, micPublishOptions],
  );

  const toggleMicrophone = useCallback(async () => {
    const enabled =
      deafenedRef.current ||
      !(pendingMicrophoneEnabled.current ?? localParticipantRef.current?.isMicrophoneEnabled ?? isMicrophoneEnabled);
    if (enabled && deafenedRef.current) {
      deafenedRef.current = false;
      setIsDeafened(false);
    }
    await changeMicrophone(enabled);
  }, [changeMicrophone, isMicrophoneEnabled]);

  const setAudioDevice = useCallback(async (kind: AudioDeviceKind, deviceId: string) => {
    (kind === "audioinput" ? setAudioInputDeviceId : setAudioOutputDeviceId)(deviceId);
    try {
      if (deviceId) window.localStorage.setItem(DEVICE_STORAGE_KEYS[kind], deviceId);
      else window.localStorage.removeItem(DEVICE_STORAGE_KEYS[kind]);
    } catch {
      // storage can be unavailable; the choice still holds for this session
    }

    const room = activeRoomRef.current;
    if (!room) return;
    try {
      await room.switchActiveDevice(kind, deviceId || "default");
    } catch (err) {
      reportFailure(err, `Couldn't switch to that ${kind === "audioinput" ? "microphone" : "speaker"}.`);
    }
  }, []);

  const setCameraDevice = useCallback(async (deviceId: string) => {
    try {
      if (deviceId) window.localStorage.setItem(CAMERA_DEVICE_STORAGE_KEY, deviceId);
      else window.localStorage.removeItem(CAMERA_DEVICE_STORAGE_KEY);
    } catch {
      // storage can be unavailable; a camera that is on still switches
    }
    const room = activeRoomRef.current;
    if (!room || !videoTrackRef.current) return;
    try {
      await room.switchActiveDevice("videoinput", deviceId || "default");
    } catch (err) {
      reportFailure(err, "Couldn't switch to that camera.");
    }
  }, []);

  const setStreamVolume = useCallback((identity: string, percent: number) => {
    const clamped = callVolumePercent(percent);
    setStreamVolumes((prev) => {
      const next = { ...prev };
      // 100 is the default, so there is nothing to remember
      if (clamped === 100) delete next[identity];
      else next[identity] = clamped;
      try {
        window.localStorage.setItem(STREAM_VOLUME_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // storage can be unavailable; the level still holds for this session
      }
      return next;
    });
  }, []);

  const _setActiveRoom = useCallback(
    (room: Room | null) => {
      releaseRoomListener.current?.();
      releaseRoomListener.current = null;
      activeRoomRef.current = room;
      if (!room) return;
      // a room only exists once joining has loaded the engine
      const { ConnectionState, RoomEvent } = voiceEngine();
      let connected = room.state === ConnectionState.Connected;
      const onConnected = () => {
        connected = true;
      };
      const onDisconnected = () => {
        // Initial connection errors are reported by the session controller.
        // A replacement device may now own this channel's temporary access.
        if (connected && activeRoomRef.current === room) resetCall(false);
      };
      room.on(RoomEvent.Connected, onConnected);
      room.on(RoomEvent.Disconnected, onDisconnected);
      releaseRoomListener.current = () => {
        room.off(RoomEvent.Connected, onConnected);
        room.off(RoomEvent.Disconnected, onDisconnected);
      };
    },
    [resetCall],
  );

  const toggleDeafen = useCallback(() => {
    const deafened = !deafenedRef.current;
    if (deafened) {
      const participant = localParticipantRef.current;
      microphoneBeforeDeafen.current =
        pendingMicrophoneEnabled.current ??
        // Before the room assigns a SID, no microphone can be published yet.
        // Preserve the join preference instead of treating that absence as a mute.
        (connectedChannelIdRef.current !== null && !participant?.sid
          ? initialMicrophoneEnabled
          : (participant?.isMicrophoneEnabled ?? isMicrophoneEnabled));
      // Silence an existing track immediately, even when an earlier capture or
      // toggle is still settling. The queued change owns the final state.
      const track = localParticipantRef.current?.getTrackPublication(TrackSource.Microphone)?.track;
      // if this fails the microphone may still be live, so they're told
      void track?.mute().catch((error) => reportFailure(error, "Couldn't mute your microphone."));
      setIsMicrophoneEnabled(false);
    }
    deafenedRef.current = deafened;
    setIsDeafened(deafened);
    void changeMicrophone(!deafened && microphoneBeforeDeafen.current);
  }, [changeMicrophone, initialMicrophoneEnabled, isMicrophoneEnabled]);

  const toggleCamera = useCallback(async () => {
    const participant = localParticipantRef.current;
    if (!participant || cameraTogglePending.current) return;
    cameraTogglePending.current = true;
    const current = () => mounted.current && localParticipantRef.current === participant;
    const enabled = !isCameraEnabled;

    try {
      if (enabled) {
        // create video track with quality settings (height based on content aspect ratio)
        // a camera only starts in a call, which loaded the engine
        const { createLocalVideoTrack } = voiceEngine();
        const videoTrack = await cameraCapture.publish(
          () =>
            createLocalVideoTrack({
              // the camera picked in settings; livekit falls back to any camera if it has gone
              deviceId: readStoredDevice("videoinput") || undefined,
              resolution: {
                width: getMaxWidth(videoSettings.quality),
                height: 1080, // max height, actual will be based on aspect ratio
              },
              frameRate: videoSettings.frameRate,
            }),
          (track) => participant.publishTrack(track, cameraPublishOptions(videoSettings, streamingLimits)),
          current,
          (track) => participant.unpublishTrack(track),
        );
        if (!videoTrack || !current()) return;
        videoTrackRef.current = videoTrack;
        setIsCameraEnabled(true);
        if (userId != null) setWebcamHidden(userId, false);
        if (connectedChannelIdRef.current != null)
          callContentFocus.request(connectedChannelIdRef.current, { kind: "camera", identity: participant.identity });
      } else {
        // unpublish and stop track
        if (videoTrackRef.current) {
          const track = videoTrackRef.current;
          videoTrackRef.current = null;
          try {
            await participant.unpublishTrack(track);
          } finally {
            track.stop();
          }
        }
        if (current()) {
          setIsCameraEnabled(false);
          const request = callContentFocus.get();
          if (
            request?.kind === "camera" &&
            request.identity === participant.identity &&
            request.channelId === connectedChannelIdRef.current
          )
            callContentFocus.clear(request.requestId);
        }
      }
    } catch (err) {
      console.error("[livekit] camera toggle error:", err);
      if (!enabled || !current()) return;
      // the button would otherwise just stay off, with no hint why
      const reason = err instanceof Error ? err.name : "";
      toast.error(
        reason === "NotAllowedError"
          ? "Allow camera access to turn your camera on"
          : reason === "NotFoundError" || reason === "OverconstrainedError"
            ? "No camera was found"
            : reason === "NotReadableError"
              ? "Your camera is in use by another app"
              : "Your camera couldn't be turned on",
      );
    } finally {
      cameraTogglePending.current = false;
    }
  }, [isCameraEnabled, videoSettings, streamingLimits, userId, setWebcamHidden]);

  /** end a shared app's sound, and take its track out of the call if it is still there */
  const endAppAudio = useCallback(async (capture: AppAudioCapture) => {
    capture.stop();
    const shared = appAudioRef.current;
    if (shared?.capture !== capture) return;
    appAudioRef.current = null;
    if (screenAudioTrackRef.current === shared.track) screenAudioTrackRef.current = null;
    setScreenShareSettings((previous) => ({ ...previous, audioEnabled: false }));
    try {
      await screenShareParticipantRef.current?.unpublishTrack(shared.track);
    } catch (err) {
      console.error("[livekit] could not stop sharing the app's sound:", err);
    }
    shared.track.stop();
  }, []);

  /** The browser ending a share's sound (its tab closed, say) takes it out of the call; the picture goes on. */
  const watchScreenAudioEnd = useCallback(
    (participant: LocalParticipant, track: LocalAudioTrack, source: MediaStreamTrack) => {
      source.addEventListener(
        "ended",
        () => {
          // a switch may have moved the share on to another source since
          if (screenAudioTrackRef.current !== track || track.mediaStreamTrack !== source) return;
          screenAudioTrackRef.current = null;
          setScreenShareSettings((previous) => ({ ...previous, audioEnabled: false }));
          track.stop();
          void participant.unpublishTrack(track).catch((error) => {
            console.error("[livekit] could not unpublish ended screen audio:", error);
          });
        },
        { once: true },
      );
    },
    [],
  );

  const stopScreenShare = useCallback(async () => {
    // Invalidate pending capture/publication before releasing the current tracks.
    screenShareGeneration.current++;
    const participant = screenShareParticipantRef.current ?? localParticipantRef.current;
    const tracks = [screenVideoTrackRef.current, screenAudioTrackRef.current].filter(
      (track): track is LocalVideoTrack | LocalAudioTrack => track !== null,
    );
    screenVideoTrackRef.current = null;
    screenAudioTrackRef.current = null;
    screenShareParticipantRef.current = null;
    appAudioRef.current?.capture.stop();
    appAudioRef.current = null;
    setIsScreenSharing(false);
    const request = callContentFocus.get();
    if (
      request?.kind === "screen" &&
      request.channelId === connectedChannelIdRef.current &&
      request.identity === participant?.identity
    )
      callContentFocus.clear(request.requestId);
    // Stop capture even if the room has gone away or unpublishing fails.
    for (const track of tracks) track.stop();
    const results = await Promise.allSettled(tracks.map((track) => participant?.unpublishTrack(track)));
    for (const result of results) {
      if (result.status === "rejected") console.error("[livekit] screenshare stop error:", result.reason);
    }
  }, []);

  useEffect(() => () => void stopScreenShare(), [stopScreenShare]);

  const startScreenShare = useCallback(
    async (settings?: Partial<ScreenShareQualitySettings>) => {
      const participant = localParticipantRef.current;
      if (!participant) return false;
      if (startingScreenShare.current) return false;
      startingScreenShare.current = true;

      // The browser's own "stop sharing" ends the capture and livekit
      // unpublishes it, but these refs are left holding the dead tracks, which
      // would otherwise block every later share.
      if (screenVideoTrackRef.current?.mediaStreamTrack.readyState === "ended") {
        await stopScreenShare();
      }

      // guard against duplicate starts based on active track refs, not async state
      if (screenVideoTrackRef.current) {
        startingScreenShare.current = false;
        return false;
      }
      const generation = ++screenShareGeneration.current;
      const isCurrent = () =>
        mounted.current && generation === screenShareGeneration.current && participant === localParticipantRef.current;
      const checkCurrent = () => {
        if (!isCurrent()) throw new DOMException("Screen sharing was cancelled.", "AbortError");
      };
      const effectiveSettings = normalizeScreenShareSettings({
        ...screenShareSettings,
        ...(settings || {}),
      });
      const { box, frameRate } = screenSharePreset(effectiveSettings, streamingLimits.screenShareMaxBitrate);
      const desktop = electronAPI.hasScreenSharePicker();
      const finishDraft = desktop
        ? desktopShareDraft.begin(effectiveSettings, streamingLimits.screenShareMaxBitrate)
        : undefined;
      const acquired: Array<LocalVideoTrack | LocalAudioTrack> = [];
      let appCapture: AppAudioCapture | null = null;

      try {
        // a share only starts in a call, which loaded the engine; nothing is awaited before the picker
        const screenTracks = await voiceEngine().captureScreenTracks({
          // Desktop users choose sound beside their source; make available sound selectable.
          audioEnabled: desktop || effectiveSettings.audioEnabled,
          width: box.width,
          height: box.height,
          frameRate,
        });
        acquired.push(...screenTracks);
        checkCurrent();
        screenShareParticipantRef.current = participant;

        for (const track of screenTracks) {
          if (track.kind === "video") {
            const videoTrack = track as LocalVideoTrack;
            screenVideoTrackRef.current = videoTrack;
            videoTrack.mediaStreamTrack.addEventListener(
              "ended",
              () => {
                if (screenVideoTrackRef.current === videoTrack) void stopScreenShare();
              },
              { once: true },
            );
            // before publishing, so the encoder is set up for the size it will actually get
            await constrainScreenCapture(videoTrack.mediaStreamTrack, effectiveSettings);
            // The desktop picker may have changed quality and codec during capture.
            const publishOptions = await screenSharePublishOptions(
              effectiveSettings,
              streamingLimits.screenShareMaxBitrate,
            );
            checkCurrent();
            await participant.publishTrack(videoTrack, publishOptions);
            // livekit publishes with the server's first allowed codec when the one asked for is not allowed
            const requestedCodec = publishOptions.videoCodec;
            if (
              videoTrack.codec &&
              videoTrack.codec !== requestedCodec &&
              effectiveSettings.codec !== "auto" &&
              !warnedCodecFallback
            ) {
              warnedCodecFallback = true;
              toast.warning(`This server doesn't allow ${codecLabel(requestedCodec)} for streams`, {
                description: `Your screen is being shared in ${videoTrack.codec.toUpperCase()} instead.`,
              });
            }
          } else if (track.kind === "audio") {
            screenAudioTrackRef.current = track as LocalAudioTrack;
            watchScreenAudioEnd(participant, track as LocalAudioTrack, track.mediaStreamTrack);
            await participant.publishTrack(track, {
              name: "screen_audio",
              audioPreset: { maxBitrate: screenAudioBitrate(effectiveSettings, streamingLimits) },
              // Chrome does not report a capture's channel count, so livekit
              // would otherwise take system audio for mono
              forceStereo: true,
            });
          }
          checkCurrent();
        }

        // The desktop app can share one app's sound instead of the whole
        // system's. That comes as a track of its own, once the picture is shared.
        if (effectiveSettings.audioEnabled && !screenAudioTrackRef.current) {
          let capture: AppAudioCapture | null = null;
          const started = await startAppAudio(() => {
            if (!capture) return;
            toast.error("The shared app's sound stopped", {
              description: "Your screen is still being shared, without sound. Share again to pick the app's sound.",
            });
            void endAppAudio(capture);
          });
          if (started.status === "started") appCapture = started.capture;
          checkCurrent();
          if (started.status === "failed") {
            toast.error("Couldn't share the app's sound", {
              description:
                "Your screen is being shared without sound. The app may have closed or stopped playing; share again to pick it, or share the whole system's sound.",
            });
          } else if (started.status === "started") {
            capture = started.capture;
            const track = new (voiceEngine().LocalAudioTrack)(capture.track, undefined, true);
            acquired.push(track);
            track.source = TrackSource.ScreenShareAudio;
            appAudioRef.current = { capture, track };
            screenAudioTrackRef.current = track;
            await participant.publishTrack(track, {
              name: "screen_audio",
              source: TrackSource.ScreenShareAudio,
              audioPreset: { maxBitrate: screenAudioBitrate(effectiveSettings, streamingLimits) },
              forceStereo: true,
            });
            checkCurrent();
          }
        }

        checkCurrent();
        screenShareAudioWanted.current = effectiveSettings.audioEnabled;
        // Remember applied settings only after capture and publication succeed.
        setScreenShareSettings({ ...effectiveSettings, audioEnabled: screenAudioTrackRef.current !== null });
        setIsScreenSharing(true);
        if (connectedChannelIdRef.current !== null)
          callContentFocus.request(connectedChannelIdRef.current, { kind: "screen", identity: participant.identity });
        return true;
      } catch (err) {
        const cancelled = !isCurrent();
        appCapture?.stop();
        for (const track of acquired) track.stop();
        await Promise.allSettled(acquired.map((track) => participant.unpublishTrack(track)));
        if (screenVideoTrackRef.current && acquired.includes(screenVideoTrackRef.current))
          screenVideoTrackRef.current = null;
        if (screenAudioTrackRef.current && acquired.includes(screenAudioTrackRef.current))
          screenAudioTrackRef.current = null;
        if (appAudioRef.current?.capture === appCapture) appAudioRef.current = null;
        if (screenShareParticipantRef.current === participant) screenShareParticipantRef.current = null;
        if (!screenVideoTrackRef.current) setIsScreenSharing(false);
        if (cancelled) return false;
        if (err instanceof DOMException && (err.name === "AbortError" || err.name === "NotAllowedError")) return false;
        console.error("[livekit] screenshare start error:", err);
        throw err;
      } finally {
        finishDraft?.();
        startingScreenShare.current = false;
      }
    },
    [screenShareSettings, stopScreenShare, endAppAudio, watchScreenAudioEnd, streamingLimits],
  );

  const restartScreenShareWithCurrentSource = useCallback(
    async (settings?: Partial<ScreenShareQualitySettings>) => {
      const participant = localParticipantRef.current;
      const screenTrack = screenVideoTrackRef.current;

      if (!participant || !isScreenSharing || !screenTrack) return;
      if (applyingScreenShareSettings.current) throw new Error("A stream setting is already being applied.");
      applyingScreenShareSettings.current = true;

      const effectiveSettings = normalizeScreenShareSettings({
        ...screenShareSettings,
        ...(settings || {}),
      });

      const previousConstraints = screenTrack.mediaStreamTrack.getConstraints();
      const previousHint = screenTrack.mediaStreamTrack.contentHint;
      const generation = screenShareGeneration.current;
      const codecChanged = effectiveSettings.codec !== normalizeScreenShareCodec(screenShareSettings.codec);
      const isCurrent = () =>
        mounted.current &&
        generation === screenShareGeneration.current &&
        screenVideoTrackRef.current === screenTrack &&
        participant === localParticipantRef.current;
      const publishCodec = async (profile: ScreenShareQualitySettings) => {
        const options = await screenSharePublishOptions(profile, streamingLimits.screenShareMaxBitrate);
        if (!isCurrent()) return false;
        await participant.unpublishTrack(screenTrack, false);
        if (!isCurrent()) return false;
        await participant.publishTrack(screenTrack, options);
        if (isCurrent()) return true;
        // A stop/leave during negotiation must also remove the late publication.
        screenTrack.stop();
        await participant.unpublishTrack(screenTrack);
        return false;
      };

      try {
        if (effectiveSettings.audioEnabled && !screenShareSettings.audioEnabled) {
          throw new Error("Restart sharing to enable audio.");
        }
        await constrainScreenCapture(screenTrack.mediaStreamTrack, effectiveSettings);
        if (!isCurrent()) return;
        if (codecChanged) {
          // The codec is negotiated when publishing. Preserve capture while replacing only this publication.
          if (!(await publishCodec(effectiveSettings))) return;
        } else {
          await retuneScreenShareEncoder(screenTrack, effectiveSettings, streamingLimits.screenShareMaxBitrate);
        }
        if (!isCurrent()) return;
        await screenTrack.setDegradationPreference(
          screenSharePreset(effectiveSettings, Infinity).degradationPreference,
        );
        if (!isCurrent()) return;
        await setAudioBitrate(
          screenAudioTrackRef.current ?? undefined,
          screenAudioBitrate(effectiveSettings, streamingLimits),
        );
        if (generation !== screenShareGeneration.current || screenVideoTrackRef.current !== screenTrack) return;

        // Turning audio on needs a fresh capture; turning it off ends only audio.
        if (!effectiveSettings.audioEnabled && screenAudioTrackRef.current) {
          const audioTrack = screenAudioTrackRef.current;
          screenAudioTrackRef.current = null;
          appAudioRef.current?.capture.stop();
          appAudioRef.current = null;
          audioTrack.stop();
          try {
            await participant.unpublishTrack(audioTrack);
          } catch (error) {
            console.error("[livekit] could not unpublish stopped screen audio:", error);
          }
        }
        if (generation === screenShareGeneration.current && screenVideoTrackRef.current === screenTrack) {
          screenShareAudioWanted.current = effectiveSettings.audioEnabled;
          setScreenShareSettings({ ...effectiveSettings, audioEnabled: screenAudioTrackRef.current !== null });
        }
      } catch (err) {
        if (!isCurrent()) return;
        // Keep the displayed profile and active capture consistent on rejection.
        if (isCurrent()) {
          try {
            await screenTrack.mediaStreamTrack.applyConstraints(previousConstraints);
            if (!isCurrent()) return;
            screenTrack.mediaStreamTrack.contentHint = previousHint;
            if (codecChanged) {
              if (!(await publishCodec(screenShareSettings))) return;
            } else {
              await retuneScreenShareEncoder(screenTrack, screenShareSettings, streamingLimits.screenShareMaxBitrate);
            }
            if (!isCurrent()) return;
            await screenTrack.setDegradationPreference(
              screenSharePreset(screenShareSettings, Infinity).degradationPreference,
            );
            if (!isCurrent()) return;
            await setAudioBitrate(
              screenAudioTrackRef.current ?? undefined,
              screenAudioBitrate(screenShareSettings, streamingLimits),
            );
          } catch (rollbackError) {
            if (!isCurrent()) return;
            console.error("[livekit] could not restore the previous screen share settings:", rollbackError);
          }
        }
        console.error("[livekit] screenshare settings apply error:", err);
        throw err;
      } finally {
        applyingScreenShareSettings.current = false;
      }
    },
    [isScreenSharing, screenShareSettings, streamingLimits],
  );

  /**
   * Point the running share at another window or screen, picked afresh. The
   * published tracks stay and only what feeds them changes, so viewers keep
   * watching instead of seeing the stream end and start again. The sound
   * follows the new pick: its app's in the desktop app, the system's, a
   * browser tab's, or none.
   */
  const switchScreenShareSource = useCallback(async () => {
    const participant = screenShareParticipantRef.current;
    const videoTrack = screenVideoTrackRef.current;
    if (!participant || !videoTrack || participant !== localParticipantRef.current) return;
    if (applyingScreenShareSettings.current) throw new Error("A stream setting is already being applied.");
    applyingScreenShareSettings.current = true;

    const settings = screenShareSettings;
    const wantsAudio = screenShareAudioWanted.current ?? settings.audioEnabled;
    const generation = screenShareGeneration.current;
    const isCurrent = () =>
      mounted.current && generation === screenShareGeneration.current && screenVideoTrackRef.current === videoTrack;
    const checkCurrent = () => {
      if (!isCurrent()) throw new DOMException("Switching the stream was cancelled.", "AbortError");
    };
    let source: ScreenSource | null = null;
    let appCapture: AppAudioCapture | null = null;

    try {
      const { box, frameRate } = screenSharePreset(settings, streamingLimits.screenShareMaxBitrate);
      // asked for before anything is awaited, while the click still lets a picker open
      source = await voiceEngine().captureScreenSource({
        audioEnabled: wantsAudio,
        width: box.width,
        height: box.height,
        frameRate,
      });
      checkCurrent();
      const picked = source;

      await constrainScreenCapture(picked.video, settings);
      checkCurrent();
      const previousVideo = videoTrack.mediaStreamTrack;
      await videoTrack.replaceTrack(picked.video, true);
      previousVideo.stop();
      picked.video.addEventListener(
        "ended",
        () => {
          if (screenVideoTrackRef.current === videoTrack && videoTrack.mediaStreamTrack === picked.video)
            void stopScreenShare();
        },
        { once: true },
      );
      checkCurrent();

      const previousApp = appAudioRef.current;
      const audio = await nextShareAudio<AppAudioCapture>({
        displayAudio: picked.audio,
        wantsAudio,
        previousApp: previousApp?.capture ?? null,
        startApp: () =>
          startAppAudio(() => {
            if (!appCapture) return;
            toast.error("The shared app's sound stopped", {
              description: "Your screen is still being shared, without sound. Change window to pick the app's sound.",
            });
            void endAppAudio(appCapture);
          }),
      });
      if (appAudioRef.current === previousApp) appAudioRef.current = null;
      if (audio.kind === "app") appCapture = audio.capture;
      checkCurrent();

      const nextAudio = audio.kind === "display" ? audio.track : audio.kind === "app" ? audio.capture.track : null;
      const audioTrack = screenAudioTrackRef.current;
      if (audioTrack && nextAudio) {
        const previousAudio = audioTrack.mediaStreamTrack;
        await audioTrack.replaceTrack(nextAudio, true);
        if (previousAudio !== nextAudio) previousAudio.stop();
      } else if (audioTrack) {
        screenAudioTrackRef.current = null;
        audioTrack.stop();
        await participant.unpublishTrack(audioTrack).catch((error) => {
          console.error("[livekit] could not stop the previous source's sound:", error);
        });
      } else if (nextAudio) {
        const track = new (voiceEngine().LocalAudioTrack)(nextAudio, undefined, true);
        track.source = TrackSource.ScreenShareAudio;
        screenAudioTrackRef.current = track;
        await participant.publishTrack(track, {
          name: "screen_audio",
          source: TrackSource.ScreenShareAudio,
          audioPreset: { maxBitrate: screenAudioBitrate(settings, streamingLimits) },
          forceStereo: true,
        });
      }
      checkCurrent();

      const shared = screenAudioTrackRef.current;
      if (shared && audio.kind === "display") watchScreenAudioEnd(participant, shared, audio.track);
      if (shared && audio.kind === "app") appAudioRef.current = { capture: audio.capture, track: shared };
      if (audio.kind === "none" && audio.failed) {
        toast.error("Couldn't share the app's sound", {
          description:
            "The new window is being shared without sound. The app may have closed or stopped playing; change window again to pick it, or share the whole system's sound.",
        });
      }
      setScreenShareSettings({ ...settings, audioEnabled: shared !== null });
    } catch (err) {
      // let go of whatever was picked that the stream did not end up carrying
      if (source && videoTrack.mediaStreamTrack !== source.video) source.video.stop();
      if (source?.audio && screenAudioTrackRef.current?.mediaStreamTrack !== source.audio) source.audio.stop();
      if (appCapture && appAudioRef.current?.capture !== appCapture) appCapture.stop();
      if (!isCurrent()) return;
      if (err instanceof DOMException && (err.name === "AbortError" || err.name === "NotAllowedError")) return;
      console.error("[livekit] could not switch what the stream shows:", err);
      throw err;
    } finally {
      applyingScreenShareSettings.current = false;
    }
  }, [screenShareSettings, streamingLimits, stopScreenShare, endAppAudio, watchScreenAudioEnd]);

  const toggleScreenShare = useCallback(async () => {
    if (isScreenSharing) {
      await stopScreenShare();
      return;
    }

    await startScreenShare();
  }, [isScreenSharing, startScreenShare, stopScreenShare]);

  const _updateRoomState = useCallback(
    (state: {
      roomName?: string;
      connectionState?: string;
      participants?: ParticipantInfo[];
      isConnected?: boolean;
    }) => {
      if (state.roomName !== undefined) setRoomName(state.roomName);
      if (state.connectionState !== undefined) setConnectionState(state.connectionState);
      // LiveKit reports every audio level and connection quality change; only a
      // change to what is shown here is worth a render of everything in the call
      const next = state.participants;
      if (next !== undefined) setParticipants((previous) => (sameParticipants(previous, next) ? previous : next));
      if (state.isConnected !== undefined) setIsConnected(state.isConnected);
    },
    [],
  );

  const _updateLocalState = useCallback(
    (state: { isMicrophoneEnabled?: boolean; isCameraEnabled?: boolean; isScreenSharing?: boolean }) => {
      if (state.isMicrophoneEnabled !== undefined) {
        setIsMicrophoneEnabled(state.isMicrophoneEnabled && !deafenedRef.current);
        if (state.isMicrophoneEnabled && deafenedRef.current) void changeMicrophone(false);
      }
      if (state.isCameraEnabled !== undefined) setIsCameraEnabled(state.isCameraEnabled);
      if (state.isScreenSharing !== undefined) setIsScreenSharing(state.isScreenSharing);
    },
    [changeMicrophone],
  );

  const _setLocalParticipant = useCallback(
    (participant: LocalParticipant | null) => {
      if (screenShareParticipantRef.current && screenShareParticipantRef.current !== participant)
        void stopScreenShare();
      localParticipantRef.current = participant;
      setLocalParticipantSid(participant?.sid || null);
    },
    [stopScreenShare],
  );

  const failConnection = useCallback((error: unknown) => {
    setOutgoingCallChannelId(null);
    const failedChannelId = connectedChannelIdRef.current;
    setRequestedStream((current) => (current?.channelId === failedChannelId ? null : current));
    if (connectedChannelIdRef.current !== null)
      void api.live.releaseTemporaryAccess(connectedChannelIdRef.current).catch(() => {});
    setErrorChannelId(connectedChannelIdRef.current);
    setError(error instanceof Error ? error.message : "Voice connection failed");
    setErrorCode(null);
    setIsConnected(false);
    setConnectionState("disconnected");
    setLivekitToken(null);
    setConnectedChannelId(null);
    connectedChannelIdRef.current = null;
    localParticipantRef.current = null;
  }, []);

  const _setConnectionError = useCallback(
    (error: unknown) => {
      const channelId = connectedChannelIdRef.current;
      if (!(error instanceof VoiceServerBlockedError) || channelId === null) return failConnection(error);
      // The page's policy predates this voice server (another instance's, met since the page loaded).
      // A page loaded now is allowed to reach it, so load it again and join from there; when that
      // would not help, or has just been tried, the failure is shown as any other.
      const generation = joinGeneration.current;
      void reloadForVoiceServer(error.serverUrl, () =>
        saveVoiceResume(channelId, initialMicrophoneEnabledRef.current),
      ).then((reloading) => {
        if (reloading || !mounted.current) return;
        if (generation === joinGeneration.current && connectedChannelIdRef.current === channelId) failConnection(error);
      });
    },
    [failConnection, saveVoiceResume],
  );

  const updateAudioSettings = useCallback((settings: Partial<AudioQualitySettings>) => {
    setAudioSettings((prev) => normalizeAudioSettings({ ...prev, ...settings }));
  }, []);

  const updateVideoSettings = useCallback((settings: Partial<VideoQualitySettings>) => {
    setVideoSettings((prev) => ({ ...prev, ...settings }));
  }, []);

  const updateScreenShareSettings = useCallback((settings: Partial<ScreenShareQualitySettings>) => {
    setScreenShareSettings((prev) => ({ ...prev, ...settings }));
  }, []);

  // Recreated only when something in it changes: this provider also renders
  // on every data context change, which nothing reading the call needs to see.
  const value = useMemo<LivekitContextType>(
    () => ({
      livekitToken,
      initialMicrophoneEnabled,
      serverUrl,
      encryptionKey,
      isLoading,
      error,
      errorCode,
      errorChannelId,
      roomName,
      connectionState,
      participants,
      isConnected,
      connectedChannelId,
      outgoingCallChannelId,
      userLeftChannelId,
      requestedStream,
      requestStream,
      clearRequestedStream,
      isMicrophoneEnabled,
      isCameraEnabled,
      isScreenSharing,
      isDeafened,
      localParticipantSid,
      hiddenWebcams,
      setWebcamHidden,
      audioInputDeviceId,
      audioOutputDeviceId,
      setAudioDevice,
      setCameraDevice,
      streamVolumes,
      setStreamVolume,
      streamViewers,
      audioSettings,
      videoSettings,
      screenShareSettings,
      microphonePublishOptions: micPublishOptions,
      joinRTC,
      startCallRTC,
      leaveRTC,
      toggleMicrophone,
      toggleDeafen,
      toggleCamera,
      toggleScreenShare,
      startScreenShare,
      stopScreenShare,
      restartScreenShareWithCurrentSource,
      switchScreenShareSource,
      updateAudioSettings,
      updateVideoSettings,
      updateScreenShareSettings,
      _updateRoomState,
      _updateLocalState,
      _setLocalParticipant,
      _setConnectionError,
      _setActiveRoom,
      _setStreamViewers,
    }),
    [
      livekitToken,
      initialMicrophoneEnabled,
      serverUrl,
      encryptionKey,
      isLoading,
      error,
      errorCode,
      errorChannelId,
      roomName,
      connectionState,
      participants,
      isConnected,
      connectedChannelId,
      outgoingCallChannelId,
      userLeftChannelId,
      requestedStream,
      requestStream,
      clearRequestedStream,
      isMicrophoneEnabled,
      isCameraEnabled,
      isScreenSharing,
      isDeafened,
      localParticipantSid,
      hiddenWebcams,
      setWebcamHidden,
      audioInputDeviceId,
      audioOutputDeviceId,
      setAudioDevice,
      setCameraDevice,
      streamVolumes,
      setStreamVolume,
      streamViewers,
      audioSettings,
      videoSettings,
      screenShareSettings,
      micPublishOptions,
      joinRTC,
      startCallRTC,
      leaveRTC,
      toggleMicrophone,
      toggleDeafen,
      toggleCamera,
      toggleScreenShare,
      startScreenShare,
      stopScreenShare,
      restartScreenShareWithCurrentSource,
      switchScreenShareSource,
      updateAudioSettings,
      updateVideoSettings,
      updateScreenShareSettings,
      _updateRoomState,
      _updateLocalState,
      _setLocalParticipant,
      _setConnectionError,
      _setActiveRoom,
      _setStreamViewers,
    ],
  );

  return <LivekitContext.Provider value={value}>{children}</LivekitContext.Provider>;
};
