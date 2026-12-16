import { useCallback, useEffect, useRef, useState } from "react";
import { TrackKind } from "../lib/voice/sources";

// the chain, and livekit with it, loads when the preview starts rather than with settings
import type { MicProcessor } from "../lib/micProcessor";
import { acquireMicPreviewPlayback } from "../lib/micMonitoring";
import {
  MIN_SENSITIVITY_DB,
  acquireVoiceAudioContext,
  micCaptureOptions,
  micProcessingConfig,
  normalizeVoiceInput,
  useEnhancedAvailability,
  type MicSettings,
} from "../lib/micPipeline";
import { usePushToTalk } from "./usePushToTalk";

export interface MicLevel {
  /** dBFS going into the gate, after noise suppression and input volume */
  db: number;
  /** whether the gate is letting it through, i.e. whether this would be sent */
  open: boolean;
  /** the level the gate opens at, which moves with the background when automatic */
  threshold: number | null;
}

const SILENT: MicLevel = { db: MIN_SENSITIVITY_DB, open: false, threshold: null };

interface PreviewSession {
  context: AudioContext;
  stream: MediaStream;
  processor: MicProcessor;
  release: () => void;
  player: HTMLAudioElement | null;
  releasePlayback?: () => void;
  captureKey: string;
}

/**
 * The settings screen's mic test: the microphone run through the same chain a
 * call uses, so the meter (and, with playback on, what you hear) is what
 * other people would get, noise suppression and gate included.
 *
 * It runs in the shared voice audio context, alongside a call if one is going.
 */
export function useMicPreview(settings: MicSettings, inputDeviceId: string, outputDeviceId: string) {
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState<MicLevel>(SILENT);
  const [error, setError] = useState<string | null>(null);
  const [playback, setPlayback] = useState(false);
  // A completed start must reconcile changes made while capture or worklets
  // were still loading, even when no setting changes after it finishes.
  const [sessionRevision, setSessionRevision] = useState(0);
  const availability = useEnhancedAvailability();

  const sessionRef = useRef<PreviewSession | null>(null);
  // bumped by every start and stop, so a start still waiting on the browser gives up
  const generation = useRef(0);
  const starting = useRef<Promise<void>>(Promise.resolve());
  const transmitting = useRef(false);
  const silenced = useRef(false);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const devicesRef = useRef({ input: inputDeviceId, output: outputDeviceId });
  devicesRef.current = { input: inputDeviceId, output: outputDeviceId };

  const captureKeyFor = (context: BaseAudioContext) =>
    JSON.stringify(micCaptureOptions(settingsRef.current, devicesRef.current.input, context));

  const stopPlayer = (session: PreviewSession) => {
    if (!session.player) return;
    session.player.pause();
    session.player.srcObject = null;
    session.player = null;
    session.releasePlayback?.();
    session.releasePlayback = undefined;
  };

  const startPlayer = (session: PreviewSession) => {
    const track = session.processor.processedTrack;
    if (session.player || !track) return;
    const player = new Audio();
    const voice = normalizeVoiceInput(settingsRef.current);
    player.volume =
      voice.voiceFilter !== "off" && voice.voiceFilterSidetone ? voice.voiceFilterSidetoneVolume / 100 : 1;
    player.srcObject = new MediaStream([track]);
    const output = devicesRef.current.output;
    const withSink = player as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    session.player = player;
    session.releasePlayback = acquireMicPreviewPlayback();
    void (async () => {
      if (output && withSink.setSinkId) await withSink.setSinkId(output);
      // An output change, stop, or recapture may have disposed this player
      // while its selected device was being opened.
      if (session.player !== player) return;
      await player.play();
    })().catch(() => {
      if (session.player !== player) return;
      stopPlayer(session);
      setError("Unable to play microphone audio. Check your output device and try playback again.");
    });
  };

  const stop = useCallback(() => {
    generation.current++;
    const session = sessionRef.current;
    sessionRef.current = null;
    if (session) {
      stopPlayer(session);
      session.processor.processedTrack?.stop();
      void session.processor.destroy();
      session.stream.getTracks().forEach((track) => track.stop());
      session.release();
    }
    setTesting(false);
    setLevel(SILENT);
  }, []);

  const start = useCallback(() => {
    stop();
    const current = ++generation.current;
    setError(null);

    const run = async () => {
      if (current !== generation.current) return;
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("Microphone access is not available in this environment.");
        return;
      }

      const audio = acquireVoiceAudioContext();
      let stream: MediaStream | null = null;
      let processor: MicProcessor | null = null;
      try {
        // started from a click, so this is allowed to resume a suspended context
        await audio.context.resume();
        if (current !== generation.current) throw new Error("superseded");
        const captureKey = captureKeyFor(audio.context);
        const { channelCount, echoCancellation, noiseSuppression, autoGainControl, deviceId } = micCaptureOptions(
          settingsRef.current,
          devicesRef.current.input,
          audio.context,
        );
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount, echoCancellation, noiseSuppression, autoGainControl, deviceId },
        });
        if (current !== generation.current) throw new Error("superseded");

        const { MicProcessor } = await import("../lib/micProcessor");
        if (current !== generation.current) throw new Error("superseded");
        processor = new MicProcessor(micProcessingConfig(settingsRef.current, audio.context));
        processor.setTransmitting(transmitting.current);
        processor.setSilenced(silenced.current);
        processor.setLevelListener((db, open, threshold) => {
          if (current === generation.current) setLevel({ db, open, threshold });
        });
        await processor.init({
          kind: TrackKind.Audio,
          track: stream.getAudioTracks()[0],
          audioContext: audio.context,
        });
        if (current !== generation.current) throw new Error("superseded");

        const session: PreviewSession = {
          context: audio.context,
          stream,
          processor,
          release: audio.release,
          player: null,
          captureKey,
        };
        sessionRef.current = session;
        setTesting(true);
        setSessionRevision(current);
      } catch (err) {
        processor?.processedTrack?.stop();
        void processor?.destroy();
        stream?.getTracks().forEach((track) => track.stop());
        audio.release();
        if (current !== generation.current) return;
        console.error("[voice] mic test failed:", err);
        setError("Unable to access microphone. Please check permissions.");
        setTesting(false);
      }
    };
    // Browser permission prompts cannot be cancelled. Finish and dispose a
    // superseded capture before opening another one.
    const pending = starting.current.then(run, run);
    starting.current = pending;
    return pending;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stop]);

  // Levels, the gate and noise suppression change on the running chain. A
  // change the capture itself depends on (device, browser noise suppression)
  // starts it again.
  useEffect(() => {
    const session = sessionRef.current;
    if (!session) return;
    if (captureKeyFor(session.context) !== session.captureKey) {
      void start();
      return;
    }
    session.processor.configure(micProcessingConfig(settings, session.context));
    if (session.player) {
      const voice = normalizeVoiceInput(settings);
      session.player.volume =
        voice.voiceFilter !== "off" && voice.voiceFilterSidetone ? voice.voiceFilterSidetoneVolume / 100 : 1;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, inputDeviceId, start, sessionRevision, availability]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session) return;
    // restarted on an output change, since the sink is picked when it starts
    stopPlayer(session);
    if (playback) startPlayer(session);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback, sessionRevision, outputDeviceId]);

  useEffect(() => stop, [stop]);

  const voice = normalizeVoiceInput(settings);
  const pushToTalkHeld = usePushToTalk(voice.pushToTalkKey, voice.inputMode === "pushToTalk", (pressed) => {
    transmitting.current = pressed;
    sessionRef.current?.processor.setTransmitting(pressed);
  });
  // push to mute is held the same way under voice activity, and shuts the test's gate as it does the call's
  const pushToMuteHeld = usePushToTalk(voice.pushToMuteKey, voice.inputMode === "voiceActivity", (pressed) => {
    silenced.current = pressed;
    sessionRef.current?.processor.setSilenced(pressed);
  });

  return { testing, level, error, playback, setPlayback, start, stop, pushToTalkHeld, pushToMuteHeld };
}
