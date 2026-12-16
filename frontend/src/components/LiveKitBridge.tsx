import { useEffect, useState, useRef, useSyncExternalStore } from "react";
import {
  useConnectionState,
  useParticipants,
  useTracks,
  useRoomInfo,
  useLocalParticipant,
  useRoomContext,
} from "@livekit/components-react";
import { Track } from "livekit-client";
import { useLivekit } from "../contexts/LivekitContext";
import { ParticipantVolumeBridge } from "./ParticipantVolumeBridge";
import { MicProcessorBridge } from "./MicProcessorBridge";
import { SoundboardBridge } from "./SoundboardBridge";
import { StreamViewersBridge } from "./StreamViewersBridge";
import { VoicePingBridge } from "./VoicePingBridge";
import { CallHistoryBridge } from "./CallHistoryBridge";
import { EntranceSoundBridge } from "./EntranceSoundBridge";
import { useTransmitting } from "../hooks/useTransmitting";
import { entranceSoundActivity, soundboardClipActivity } from "../lib/entranceSoundActivity";
import { setActiveRoom } from "../lib/voice/activeRoom";

import { RoomAudioRenderer, RoomContext } from "@livekit/components-react";
import { Room, RoomOptions, ExternalE2EEKeyProvider, type LocalAudioTrack } from "livekit-client";
import { toast } from "sonner";
import { acquireVoiceAudioContext, createMicTrack, micCaptureOptions } from "../lib/micPipeline";
import { microphoneFailureMessage } from "../lib/microphoneFailure";
import { VoiceServerBlockedError, watchVoiceServerPolicy } from "../lib/voiceServerPolicy";
import {
  ENTRANCE_SOUND_ATTRIBUTE,
  RtcSessionController,
  SOUNDBOARD_TRACK_NAME,
  waitForVoiceAuthorization,
} from "@refract-chat/sdk";

import "@livekit/components-styles";
import { reportFailure } from "../lib/reportFailure";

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
  isSoundboardPlaying: boolean;
  isEntranceSoundPlaying: boolean;
  hasEntranceSound: boolean;
}

// Bridge component to sync livekit hooks with context
export function RoomStateBridge() {
  const connectionState = useConnectionState();
  const participants = useParticipants();
  const roomInfo = useRoomInfo();
  const { localParticipant } = useLocalParticipant();
  const room = useRoomContext();
  const { _updateRoomState, _updateLocalState, _setLocalParticipant } = useLivekit();
  // the speaking ring: lit while someone is actually sending audio
  const transmitting = useTransmitting(localParticipant?.identity);
  const entrances = useSyncExternalStore(entranceSoundActivity.subscribe, () => entranceSoundActivity.playingIn(room));
  // a phone's clips are played here from sound IDs, with no track of their own to show for them
  const clips = useSyncExternalStore(soundboardClipActivity.subscribe, () => soundboardClipActivity.playingIn(room));

  const tracks = useTracks(
    [Track.Source.Camera, Track.Source.ScreenShare, Track.Source.ScreenShareAudio, Track.Source.Unknown],
    { onlySubscribed: false },
  );

  // sync local participant to context
  useEffect(() => {
    _setLocalParticipant(localParticipant);
  }, [localParticipant, localParticipant?.sid, connectionState, _setLocalParticipant]);

  // sync room state to context
  useEffect(() => {
    const participantInfos: ParticipantInfo[] = participants.map((p) => {
      const hasScreenShare = tracks.some(
        (t) => t.source === Track.Source.ScreenShare && t.participant.sid === p.sid && t.publication?.isEnabled,
      );
      const hasScreenAudio = tracks.some(
        (t) => t.source === Track.Source.ScreenShareAudio && t.participant.sid === p.sid && t.publication?.isEnabled,
      );

      return {
        sid: p.sid,
        identity: p.identity,
        name: p.name,
        isLocal: p.isLocal,
        hasEntranceSound: !!p.attributes?.[ENTRANCE_SOUND_ATTRIBUTE],
        // Transmitting, not loud: the server's audio level is a coarse estimate
        // updated a couple of times a second, and knows nothing of a gate or
        // push to talk. A muted microphone is never speaking, even with push to
        // talk held.
        isSpeaking: p.isMicrophoneEnabled && transmitting[p.identity] === true,
        isEntranceSoundPlaying: entrances.has(p.identity),
        isMicrophoneEnabled: p.isMicrophoneEnabled,
        hasCamera: p.isCameraEnabled,
        hasScreenShare,
        hasScreenAudio,
        isSoundboardPlaying:
          clips.has(p.identity) ||
          tracks.some(
            (t) =>
              t.participant.sid === p.sid &&
              t.publication?.trackName === SOUNDBOARD_TRACK_NAME &&
              !t.publication.isMuted,
          ),
      };
    });

    _updateRoomState({
      roomName: roomInfo.name,
      connectionState,
      participants: participantInfos,
      isConnected: connectionState === "connected",
    });
  }, [connectionState, participants, roomInfo.name, _updateRoomState, transmitting, tracks, entrances, clips]);

  // sync local participant state to context
  useEffect(() => {
    if (!localParticipant) return;

    _updateLocalState({
      isMicrophoneEnabled: localParticipant.isMicrophoneEnabled,
      isCameraEnabled: localParticipant.isCameraEnabled,
      isScreenSharing: localParticipant.isScreenShareEnabled,
    });
  }, [
    localParticipant,
    localParticipant?.isMicrophoneEnabled,
    localParticipant?.isCameraEnabled,
    localParticipant?.isScreenShareEnabled,
    _updateLocalState,
  ]);

  return null;
}

/**
 * The call's room: it connects with each token LivekitContext is given, mounts
 * the bridges that follow the room, and hands the room to the surfaces that
 * draw the call (lib/voice/activeRoom). App loads it with the first call, with
 * livekit, and keeps it mounted after; it never wraps the app itself.
 */
export function CallRoom() {
  const {
    livekitToken,
    serverUrl,
    encryptionKey,
    initialMicrophoneEnabled,
    isDeafened,
    audioSettings,
    microphonePublishOptions,
    audioInputDeviceId,
    audioOutputDeviceId,
    _setConnectionError,
    _setActiveRoom,
  } = useLivekit();
  const [session, setSession] = useState<{ token: string; url: string; room: Room } | null>(null);
  const audioSettingsRef = useRef(audioSettings);
  const deafenedRef = useRef(isDeafened);
  deafenedRef.current = isDeafened;
  const publishingMicrophone = useRef<LocalAudioTrack | null>(null);
  useEffect(() => {
    if (isDeafened)
      void publishingMicrophone.current
        ?.mute()
        .catch((error) => reportFailure(error, "Couldn't mute your microphone."));
  }, [isDeafened]);
  audioSettingsRef.current = audioSettings;
  const micPublishRef = useRef(microphonePublishOptions);
  micPublishRef.current = microphonePublishOptions;
  // read when a call starts; a change during one is applied by setAudioDevice
  const devicesRef = useRef({ input: audioInputDeviceId, output: audioOutputDeviceId });
  devicesRef.current = { input: audioInputDeviceId, output: audioOutputDeviceId };
  const [lifecycle] = useState(
    () =>
      new RtcSessionController<{ token: string; url: string; room: Room }, LocalAudioTrack>(
        setSession,
        _setConnectionError,
      ),
  );

  useEffect(() => {
    if (!livekitToken || !serverUrl) {
      lifecycle.stop();
      return;
    }
    void lifecycle.start(() => {
      // held for the life of this room and let go in dispose; livekit does not
      // close a context it was given
      const audio = acquireVoiceAudioContext();
      const options: RoomOptions = {
        // Route remote audio through web audio rather than straight to an audio
        // element. Per-user volume above 100% depends on it: an element's volume
        // is capped at 1.0, so amplification needs the GainNode this enables.
        // It also settles the autoplay cases an element alone tends to lose.
        // The context is the shared voice one, which runs at the rate RNNoise
        // needs where the browser allows it; the microphone chain runs in it too.
        webAudioMix: { audioContext: audio.context },
        // no screenShareEncoding default: startScreenShare sets one per share from the chosen quality
        videoCaptureDefaults: {
          resolution: {
            width: 1920,
            height: 1080,
            frameRate: 30,
          },
        },
        audioCaptureDefaults: micCaptureOptions(audioSettingsRef.current, devicesRef.current.input, audio.context),
      };

      let worker: Worker | undefined;
      let keyProvider: ExternalE2EEKeyProvider | undefined;
      if (encryptionKey) {
        keyProvider = new ExternalE2EEKeyProvider();
        worker = new Worker(new URL("livekit-client/e2ee-worker", import.meta.url));
        options.encryption = { keyProvider, worker };
      }
      const room = new Room(options);
      let connectionSignal: AbortSignal;
      let appliedOutput: string | undefined;
      let outputPending: Promise<void> = Promise.resolve();
      const applyOutput = async () => {
        const context = audio.context as AudioContext & { setSinkId?: (deviceId: string) => Promise<void> };
        if (!context.setSinkId) return;
        do {
          const requested = devicesRef.current.output;
          let deviceId = requested === "default" ? "" : requested || "";
          try {
            await context.setSinkId(deviceId);
          } catch (error) {
            if (connectionSignal.aborted) return;
            console.warn("[livekit] saved audio output is unavailable; using the default:", error);
            deviceId = "";
            try {
              await context.setSinkId(deviceId);
            } catch {
              return;
            }
          }
          if (connectionSignal.aborted) return;
          // LiveKit's constructor selects the output before it acquires its
          // AudioContext. Set the actual mix first, then keep its silent media
          // elements on that device too for Chromium's echo cancellation.
          room.options.audioOutput = { deviceId };
          await Promise.allSettled(
            [...room.remoteParticipants.values()].map((participant) => participant.setAudioOutput({ deviceId })),
          );
          appliedOutput = requested;
        } while (!connectionSignal.aborted && appliedOutput !== devicesRef.current.output);
      };
      return {
        value: { token: livekitToken, url: serverUrl, room },
        prepare: async (signal) => {
          connectionSignal = signal;
          if (keyProvider && encryptionKey) {
            await keyProvider.setKey(encryptionKey);
            if (signal.aborted) return;
            await room.setE2EEEnabled(true);
          }
          if (!signal.aborted) await (outputPending = applyOutput());
        },
        connect: async () => {
          // another instance's voice server may be one this page's policy has never heard of
          const policy = watchVoiceServerPolicy(serverUrl);
          try {
            await room.connect(serverUrl, livekitToken);
          } catch (error) {
            if (await policy.blocked()) throw new VoiceServerBlockedError(serverUrl);
            throw error;
          } finally {
            policy.stop();
          }
          if (!connectionSignal.aborted && appliedOutput !== devicesRef.current.output)
            await (outputPending = applyOutput());
        },
        authorize: (signal) => waitForVoiceAuthorization(room, signal),
        captureMicrophone: async () => {
          const permissions = room.localParticipant.permissions;
          const sources = permissions?.canPublishSources;
          const canPublishAudio =
            permissions?.canPublish === true &&
            (!sources?.length || sources.includes(Track.sourceToProto(Track.Source.Microphone)));
          if (!initialMicrophoneEnabled || deafenedRef.current || !canPublishAudio) return null;

          // with its processor already attached, so push to talk and the
          // sensitivity gate apply from the first sample that goes out
          const track = await createMicTrack(audioSettingsRef.current, devicesRef.current.input, audio.context);
          if (deafenedRef.current) {
            track.stop();
            return null;
          }
          return track;
        },
        // no microphone, or no leave to use one: the call stays up and shows them muted, as they are
        microphoneUnavailable: (error) => {
          console.warn("[livekit] joined without a microphone:", error);
          toast.error(microphoneFailureMessage(error, true));
        },
        publishMicrophone: async (track: LocalAudioTrack) => {
          publishingMicrophone.current = track;
          try {
            if (deafenedRef.current) await track.mute();
            const publication = await room.localParticipant.publishTrack(track, micPublishRef.current);
            if (deafenedRef.current) await track.mute();
            return publication;
          } finally {
            if (publishingMicrophone.current === track) publishingMicrophone.current = null;
          }
        },
        disconnect: async () => {
          try {
            await room.disconnect();
          } finally {
            // A replacement room reuses this context. Finish an old native
            // device switch before releasing it to the next session.
            await outputPending;
          }
        },
        dispose: () => {
          worker?.terminate();
          audio.release();
        },
      };
    });
    return () => lifecycle.stop();
  }, [livekitToken, serverUrl, encryptionKey, initialMicrophoneEnabled, lifecycle]);

  // Keep the application mounted, but never expose an old room under a new token.
  const active = session?.token === livekitToken && session?.url === serverUrl ? session : null;

  useEffect(() => {
    _setActiveRoom(active?.room ?? null);
    setActiveRoom(active?.room ?? null);
    return () => {
      _setActiveRoom(null);
      setActiveRoom(null);
    };
  }, [active?.room, _setActiveRoom]);
  return (
    <RoomContext.Provider value={active?.room}>
      {active && (
        <>
          {/* each starts over with a new token; siblings' keys must still differ */}
          <RoomStateBridge key={`state:${active.token}`} />
          <ParticipantVolumeBridge />
          <MicProcessorBridge />
          <SoundboardBridge />
          {/* after the soundboard, which has to have the call before a sound can go into it */}
          <EntranceSoundBridge key={`entrance:${active.token}`} />
          <StreamViewersBridge />
          <VoicePingBridge />
          <CallHistoryBridge />
          <RoomAudioRenderer />
        </>
      )}
    </RoomContext.Provider>
  );
}
