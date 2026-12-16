import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { LocalAudioTrack, LocalParticipant, LocalVideoTrack, TrackPublishOptions } from "livekit-client";
// first, as livekit patches getUserMedia when it loads, which must not land on the stubs below
import "livekit-client";
import { api } from "@refract-chat/sdk";
import { LivekitProvider, useLivekit } from "../../src/contexts/LivekitContext.tsx?screenCaptureRegression";
import { callContentFocus } from "../../src/lib/callContentFocus";
import { loadVoiceEngine } from "../../src/lib/voice/loadEngine";
import { preferences } from "./screen-capture-contexts";
import { ScreenShareSettingsPopover } from "../../src/components/ScreenShareSettingsPopover.tsx?screenCaptureRegression";
import { ScreenSharePickerBridge } from "../../src/components/ScreenSharePickerBridge";
import type { ScreenSharePickRequest } from "../../src/electron";
import "./styles.css";

type LocalTrack = LocalVideoTrack | LocalAudioTrack;
const requests: DisplayMediaStreamOptions[] = [];
const cameraRequests: MediaStreamConstraints[] = [];
const cameraCaptures: MediaStreamTrack[] = [];
const publications: { source: string; options: TrackPublishOptions }[] = [];
const unpublished: string[] = [];
const activePublications = new Set<LocalTrack>();
const failures: string[] = [];
// what each switch fed the published tracks, by kind
const replaced: string[] = [];
const captures: {
  video: MediaStreamTrack;
  audio?: MediaStreamTrack;
  applied: MediaTrackConstraints[];
  parameters: Record<string, RTCRtpSendParameters>;
}[] = [];
const pending: Promise<void>[] = [];
let releaseCapture: (() => void) | undefined;
let releaseConstraints: (() => void) | undefined;
let releaseVideoPublication: (() => void) | undefined;
const desktop = new URLSearchParams(location.search).has("desktop");
const cameraFocus = new URLSearchParams(location.search).has("cameraFocus");
let pick: ((request: ScreenSharePickRequest) => void) | undefined;
let answerPick: ((sourceId: string | null, audio: boolean | string) => void) | undefined;
if (desktop) {
  window.electronAPI = {
    isElectron: true,
    platform: "win32",
    minimizeWindow() {},
    maximizeWindow() {},
    closeWindow() {},
    onScreenSharePick(callback) {
      pick = callback;
      return () => {
        pick = undefined;
      };
    },
    chooseScreenShareSource(_requestId, sourceId, audio) {
      answerPick?.(sourceId, audio);
    },
  };
}

const control = {
  ready: false,
  state: {} as { sharing: boolean; camera: boolean; channelId: number | null; settings: Record<string, unknown> },
  denyNextCamera: false,
  deferCapture: false,
  portrait: false,
  omitAudio: false,
  cancelNextCapture: false,
  startedCallbacks: 0,
  failAudioPublish: false,
  failNextVideoPublish: false,
  deferNextVideoPublish: false,
  videoPublishPaused: false,
  failUnpublish: false,
  failNextEncoding: false,
  deferNextConstraints: false,
  constraintsPaused: false,
  start: (_settings?: Record<string, unknown>) => Promise.resolve(),
  apply: (_settings: Record<string, unknown>) => Promise.resolve(),
  stop: () => Promise.resolve(),
  switch: () => Promise.resolve(),
  join: (_channelId: number) => Promise.resolve(),
  toggleCamera: () => Promise.resolve(),
  leave: () => {},
  release: () => releaseCapture?.(),
  resumeConstraints: () => releaseConstraints?.(),
  resumeVideoPublish: () => releaseVideoPublication?.(),
  settle: () => Promise.all(pending),
  endVideo() {
    const track = captures.at(-1)!.video;
    track.stop();
    track.dispatchEvent(new Event("ended"));
  },
  endAudio() {
    const track = captures.at(-1)!.audio!;
    track.stop();
    track.dispatchEvent(new Event("ended"));
  },
  snapshot() {
    return {
      requests,
      publications,
      unpublished,
      activeSources: [...activePublications].map((track) => track.source),
      replaced,
      failures,
      state: control.state,
      focus: callContentFocus.get(),
      cameraRequests,
      cameraStates: cameraCaptures.map((track) => track.readyState),
      saved: preferences.livekitScreenshareConfig,
      captures: captures.map(({ video, audio, applied, parameters }) => ({
        videoState: video.readyState,
        audioState: audio?.readyState,
        applied,
        settings: video.getSettings(),
        constraints: video.getConstraints(),
        hint: video.contentHint,
        parameters,
      })),
    };
  },
};
Object.assign(window, { screenCaptureTest: control });

if (cameraFocus) {
  Object.assign(api.live, {
    getLivekitToken: async () => ({
      success: true,
      participantToken: "camera-test-token",
      serverUrl: "wss://camera-test.invalid",
      roomName: "camera-test-room",
    }),
    releaseTemporaryAccess: async () => ({ success: true }),
  });
  Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
    configurable: true,
    value: async (options: MediaStreamConstraints) => {
      cameraRequests.push(structuredClone(options));
      if (control.denyNextCamera) {
        control.denyNextCamera = false;
        throw new DOMException("Camera permission denied", "NotAllowedError");
      }
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 45;
      canvas.getContext("2d")!.fillRect(0, 0, 80, 45);
      const stream = canvas.captureStream(30);
      cameraCaptures.push(stream.getVideoTracks()[0]);
      return stream;
    },
  });
}

Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
  configurable: true,
  value: async (options: DisplayMediaStreamOptions) => {
    requests.push(structuredClone(options));
    let includeAudio = !!options.audio && !control.omitAudio;
    if (desktop) {
      includeAudio = await new Promise<boolean>((resolve, reject) => {
        answerPick = (sourceId, audio) =>
          sourceId ? resolve(audio === true) : reject(new DOMException("The picker was closed.", "NotAllowedError"));
        pick?.({
          requestId: requests.length,
          audio: !!options.audio,
          apps: [],
          sources: [
            { id: "window:1", name: "Document", kind: "window", thumbnail: "", icon: null, audioAppId: null },
            { id: "screen:1", name: "Screen 1", kind: "screen", thumbnail: "", icon: null, audioAppId: null },
          ],
        });
      });
    }
    if (control.cancelNextCapture) {
      control.cancelNextCapture = false;
      throw new DOMException("The picker was closed.", "NotAllowedError");
    }
    if (control.deferCapture) {
      control.deferCapture = false;
      await new Promise<void>((resolve) => {
        releaseCapture = resolve;
      });
    }
    const canvas = document.createElement("canvas");
    canvas.width = 80;
    canvas.height = 45;
    canvas.getContext("2d")!.fillRect(0, 0, 80, 45);
    const video = canvas.captureStream(30).getVideoTracks()[0];
    const originalWidth = control.portrait ? 2160 : 3840;
    const originalHeight = control.portrait ? 3840 : 2160;
    let settings: MediaTrackSettings = { width: originalWidth, height: originalHeight, frameRate: 30 };
    let constraints: MediaTrackConstraints = {};
    const applied: MediaTrackConstraints[] = [];
    Object.defineProperties(video, {
      getSettings: { value: () => structuredClone(settings) },
      getConstraints: { value: () => structuredClone(constraints) },
      applyConstraints: {
        value: async (next: MediaTrackConstraints) => {
          applied.push(structuredClone(next));
          if (control.deferNextConstraints) {
            control.deferNextConstraints = false;
            control.constraintsPaused = true;
            await new Promise<void>((resolve) => {
              releaseConstraints = resolve;
            });
            control.constraintsPaused = false;
          }
          constraints = structuredClone(next);
          const max = (value: ConstrainDouble | ConstrainULong | undefined, fallback: number) =>
            typeof value === "number" ? value : (value?.max ?? fallback);
          const ratio = Math.min(
            1,
            max(next.width, originalWidth) / originalWidth,
            max(next.height, originalHeight) / originalHeight,
          );
          settings = {
            width: Math.round(originalWidth * ratio),
            height: Math.round(originalHeight * ratio),
            frameRate: max(next.frameRate, 30),
          };
        },
      },
    });
    let audio: MediaStreamTrack | undefined;
    if (includeAudio) {
      const context = new AudioContext();
      audio = context.createMediaStreamDestination().stream.getAudioTracks()[0];
    }
    captures.push({ video, audio, applied, parameters: {} });
    return new MediaStream(audio ? [video, audio] : [video]);
  },
});

const participant = {
  sid: "local-test",
  identity: "camera-test-user",
  getTrackPublication: () => undefined,
  async publishTrack(track: LocalTrack, options: TrackPublishOptions) {
    if (track.kind === "video" && control.failNextVideoPublish) {
      control.failNextVideoPublish = false;
      throw new Error("Codec publication failed");
    }
    if (track.kind === "video" && control.deferNextVideoPublish) {
      control.deferNextVideoPublish = false;
      control.videoPublishPaused = true;
      await new Promise<void>((resolve) => {
        releaseVideoPublication = resolve;
      });
      control.videoPublishPaused = false;
    }
    if (track.kind === "audio" && control.failAudioPublish) throw new Error("Audio publication failed");
    if (track.source === "camera") {
      publications.push({ source: track.source, options: structuredClone(options) });
      activePublications.add(track);
      return { track };
    }
    const capture = captures.find(
      (item) => item.video === track.mediaStreamTrack || item.audio === track.mediaStreamTrack,
    )!;
    capture.parameters[track.kind] = {
      encodings:
        track.kind === "video"
          ? [
              { scaleResolutionDownBy: 2, maxBitrate: options.screenShareEncoding!.maxBitrate / 4 },
              { scaleResolutionDownBy: 1, maxBitrate: options.screenShareEncoding!.maxBitrate },
            ].map((encoding) => ({ ...encoding, maxFramerate: options.screenShareEncoding!.maxFramerate }))
          : [{ maxBitrate: options.audioPreset!.maxBitrate }],
    } as RTCRtpSendParameters;
    track.sender = {
      getParameters: () => structuredClone(capture.parameters[track.kind]),
      async setParameters(parameters: RTCRtpSendParameters) {
        if (track.kind === "video" && control.failNextEncoding) {
          control.failNextEncoding = false;
          throw new Error("Encoder rejected settings");
        }
        capture.parameters[track.kind] = structuredClone(parameters);
      },
      async replaceTrack(next: MediaStreamTrack | null) {
        replaced.push(next?.kind ?? "none");
      },
    } as RTCRtpSender;
    // livekit's publish applies the chosen preference to the new sender, so it is part of what the encoder holds
    if (track.kind === "video")
      await (track as LocalVideoTrack).setDegradationPreference(options.degradationPreference!);
    publications.push({ source: track.source, options: structuredClone(options) });
    activePublications.add(track);
    return { track };
  },
  async unpublishTrack(track: LocalTrack, stopOnUnpublish = true) {
    unpublished.push(track.source);
    activePublications.delete(track);
    if (stopOnUnpublish) track.stop();
    if (control.failUnpublish) throw new Error("Unpublish failed");
  },
} as unknown as LocalParticipant;

function run(task: Promise<unknown>) {
  const caught = task.then(
    () => {},
    (error) => {
      failures.push(error instanceof Error ? error.message : String(error));
    },
  );
  pending.push(caught);
  return caught;
}

function Probe() {
  const context = useLivekit();
  useEffect(() => {
    context._setLocalParticipant(participant);
    // some cases share without joining, which is what loads it in the app
    void loadVoiceEngine().then(() => (control.ready = true));
  }, []);
  control.state = {
    sharing: context.isScreenSharing,
    camera: context.isCameraEnabled,
    channelId: context.connectedChannelId,
    settings: context.screenShareSettings,
  };
  control.start = (settings) => run(context.startScreenShare(settings));
  control.apply = (settings) => run(context.restartScreenShareWithCurrentSource(settings));
  control.stop = () => run(context.stopScreenShare());
  control.switch = () => run(context.switchScreenShareSource());
  control.join = async (channelId) => {
    await context.joinRTC(channelId);
    context._setLocalParticipant(participant);
    context._updateRoomState({ isConnected: true, connectionState: "connected" });
  };
  control.toggleCamera = () => run(context.toggleCamera());
  control.leave = context.leaveRTC;
  return (
    <>
      <output data-testid="state">{JSON.stringify(control.state)}</output>
      <ScreenShareSettingsPopover
        trigger={<button>Share screen</button>}
        isSharing={context.isScreenSharing}
        onStarted={() => control.startedCallbacks++}
      />
      <ScreenSharePickerBridge />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <LivekitProvider>
    <Probe />
  </LivekitProvider>,
);
