import appAudioWorkletUrl from "./appAudio.worklet.js?worker&url";
import {
  APP_AUDIO_PORT_MESSAGE,
  APP_AUDIO_PROCESSOR,
  SHARE_AUDIO_DEVICE,
} from "../../../electron/src/shared/desktopProtocol.ts";
import { electronAPI } from "./electron";

/**
 * Sharing one app's sound with a screen share, in the desktop app (Windows and
 * Linux), and on Linux the whole system's.
 *
 * The share picker offers running apps (on Windows including ones that are
 * silent; on Linux the ones with sound open). Picking one has the desktop app
 * capture that app alone, in a process of its own, instead of looping back the
 * whole system. A whole process is captured, so a browser's sound is every
 * tab's, a Refract.Chat tab playing a call included. Once the picture is
 * shared, startAppAudio asks for that capture and turns it into a track to
 * publish:
 *
 * - Windows: the sound comes on a MessagePort straight into an audio worklet
 *   (appAudio.worklet.js), which plays it into the track.
 * - Linux: the desktop app links the sound into a virtual microphone with
 *   PipeWire (linuxAudioWorker), which is opened here like any other. The whole
 *   system's sound comes the same way, less the desktop app's own, so the
 *   people in the call never hear themselves back.
 */

/** the capture's rate; the context runs at it, so nothing is resampled */
const CAPTURE_SAMPLE_RATE = 48_000;
const PORT_WAIT_MS = 5_000;
/** how long the Linux virtual microphone may take to show up once linked, and how often to look */
const DEVICE_WAIT_MS = 3_000;
const DEVICE_POLL_MS = 150;

export interface AppAudioCapture {
  /** the app's sound, to publish as the share's audio */
  track: MediaStreamTrack;
  /** end the capture, in the desktop app too */
  stop(): void;
  /**
   * End it here only. For a share switching to another app, whose start has
   * already replaced this capture in the desktop app: stopping it there would
   * end the new one instead. stop() after this still ends it in the desktop app.
   */
  release(): void;
}

/** "none" when no app was picked for the share, "failed" when one was but its sound could not be captured */
export type AppAudioStart = { status: "none" } | { status: "failed" } | { status: "started"; capture: AppAudioCapture };

/** the next port the desktop app posts this window, or null if none comes in time */
function nextAppAudioPort(timeoutMs: number): { port: Promise<MessagePort | null>; cancel(): void } {
  let finish: (port: MessagePort | null) => void = () => {};
  const port = new Promise<MessagePort | null>((resolve) => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.data?.type !== APP_AUDIO_PORT_MESSAGE || !event.ports[0]) return;
      finish(event.ports[0]);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    finish = (value) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(value);
    };
    window.addEventListener("message", onMessage);
  });
  return { port, cancel: () => finish(null) };
}

/** the Linux share's virtual microphone, once the system lists it; null if it does not show up in time */
async function shareAudioDevice(): Promise<string | null> {
  const deadline = Date.now() + DEVICE_WAIT_MS;
  for (;;) {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const device = devices.find((entry) => entry.kind === "audioinput" && entry.label.includes(SHARE_AUDIO_DEVICE));
    if (device?.deviceId) return device.deviceId;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, DEVICE_POLL_MS));
  }
}

/** open the virtual microphone the desktop app links a Linux share's sound into */
async function openShareAudioDevice(onEnded: () => void): Promise<AppAudioStart> {
  try {
    const deviceId = await shareAudioDevice();
    if (!deviceId) throw new Error("the shared sound's virtual microphone did not appear");
    // the sound as it plays, untouched: none of a microphone's processing
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: { exact: deviceId },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 2 },
        sampleRate: { ideal: CAPTURE_SAMPLE_RATE },
      },
    });
    const [track] = stream.getAudioTracks();
    if (!track) throw new Error("the shared sound's virtual microphone gave no track");

    let unsubscribe = () => {};
    let released = false;
    let stopped = false;
    const release = () => {
      if (released) return;
      released = true;
      unsubscribe();
      track.removeEventListener("ended", ended);
      track.stop();
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      release();
      electronAPI.stopAppAudio();
    };
    // the capture process exiting, or the microphone going away, ends the sound
    function ended() {
      if (released) return;
      stop();
      onEnded();
    }
    track.addEventListener("ended", ended);
    unsubscribe = electronAPI.onAppAudioEnded(ended);
    return { status: "started", capture: { track, stop, release } };
  } catch (error) {
    console.error("[screenshare] could not open the shared sound:", error);
    electronAPI.stopAppAudio();
    return { status: "failed" };
  }
}

/**
 * Start the sound picked for the share just made. onEnded is called if the
 * capture stops by itself (its process ended); stopping it does not call it.
 */
export async function startAppAudio(onEnded: () => void): Promise<AppAudioStart> {
  if (!electronAPI.hasAppAudio()) return { status: "none" };
  const waiting = nextAppAudioPort(PORT_WAIT_MS);
  const status = await electronAPI.startAppAudio();
  if (status !== "started") {
    waiting.cancel();
    return status === "device" ? openShareAudioDevice(onEnded) : { status };
  }
  const port = await waiting.port;
  if (!port) {
    electronAPI.stopAppAudio();
    return { status: "failed" };
  }

  let context: AudioContext | null = null;
  try {
    context = new AudioContext({ sampleRate: CAPTURE_SAMPLE_RATE, latencyHint: "interactive" });
    await context.audioWorklet.addModule(appAudioWorkletUrl);
    const player = new AudioWorkletNode(context, APP_AUDIO_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    player.port.postMessage({ type: "source", port }, [port]);
    const destination = context.createMediaStreamDestination();
    destination.channelCount = 2;
    player.connect(destination);
    void context.resume().catch(() => {});
    const [track] = destination.stream.getAudioTracks();

    const playing = context;
    let unsubscribe = () => {};
    let released = false;
    let stopped = false;
    const release = () => {
      if (released) return;
      released = true;
      unsubscribe();
      player.port.postMessage({ type: "destroy" });
      player.disconnect();
      track.stop();
      void playing.close().catch(() => {});
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      release();
      electronAPI.stopAppAudio();
    };
    unsubscribe = electronAPI.onAppAudioEnded(() => {
      if (released) return;
      stop();
      onEnded();
    });
    return { status: "started", capture: { track, stop, release } };
  } catch (error) {
    console.error("[screenshare] could not play the shared app's sound:", error);
    port.close();
    electronAPI.stopAppAudio();
    void context?.close().catch(() => {});
    return { status: "failed" };
  }
}
