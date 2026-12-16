import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useLocalParticipant } from "@livekit/components-react";
import { TrackEvent, type LocalAudioTrack } from "livekit-client";

import { useLivekit } from "../contexts/LivekitContext";
import { usePushToTalk } from "../hooks/usePushToTalk";
import { appAudio } from "../lib/audio";
import { localControlLink } from "../lib/localControlLink";
import { MicProcessor } from "../lib/micProcessor";
import { getMicPreviewPlayback, subscribeMicPreviewPlayback } from "../lib/micMonitoring";
import {
  currentVoiceAudioContext,
  micCaptureOptions,
  micProcessingConfig,
  needsMicProcessing,
  normalizeVoiceInput,
  setHeldMute,
  setLocalGate,
  useEnhancedAvailability,
} from "../lib/micPipeline";

// Compare requested capture constraints, not the processed output track's
// settings. Browsers may represent the same request as a value or { ideal }.
function constraintValue(value: unknown): unknown {
  if (typeof value === "object" && value !== null) {
    if ("exact" in value) return value.exact;
    if ("ideal" in value) return value.ideal;
  }
  return value;
}

function captureKey(options: MediaTrackConstraints, includeDevice = false): string {
  const values: unknown[] = [
    options.channelCount,
    options.echoCancellation,
    options.noiseSuppression,
    options.autoGainControl,
  ];
  if (includeDevice) values.push(constraintValue(options.deviceId) ?? "default");
  return JSON.stringify(values.map(constraintValue));
}

/**
 * Keeps the call's microphone chain in step with the audio settings: noise
 * suppression, input volume, the sensitivity gate, push to talk and push to
 * mute.
 *
 * The microphone is normally published with its MicProcessor already attached
 * (see createMicTrack), and this adopts it. It attaches one itself when a
 * setting starts needing it mid-call, and takes it off again when nothing
 * does (an open mic), so that case never depends on a web audio graph.
 *
 * It also passes on whether the chain's gate is open, which is what your
 * speaking ring shows: you are lit while you are transmitting.
 */
export function MicProcessorBridge(): null {
  // the hook republishes this on every local publish and unpublish, so a
  // microphone that arrives later - or is swapped for another device - is
  // picked up without watching the participant ourselves
  const { microphoneTrack } = useLocalParticipant();
  const { audioSettings, audioInputDeviceId, isDeafened } = useLivekit();
  const micTrack = microphoneTrack?.track as LocalAudioTrack | undefined;

  // held by the call for as long as this is mounted
  const context = currentVoiceAudioContext();
  // enhanced suppression failing to load changes both the config and the capture
  const availability = useEnhancedAvailability();
  // the desktop app's local control: switched on, a program outside the app may hold push to
  // talk or push to mute as the bound key does, and push to mute then needs its gate with no key bound
  const localControl = useSyncExternalStore(localControlLink.subscribe, localControlLink.isEnabled, () => false);
  const heldElsewhere = useSyncExternalStore(localControlLink.subscribe, localControlLink.clientHolds);

  const config = useMemo(
    () => micProcessingConfig(audioSettings, context),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [audioSettings, context, availability, localControl],
  );
  const captureOptions = micCaptureOptions(audioSettings, audioInputDeviceId, context);
  const desiredCaptureKey = captureKey(captureOptions);
  const desiredRef = useRef({ config, captureOptions });
  desiredRef.current = { config, captureOptions };

  const processorRef = useRef<MicProcessor | null>(null);
  const transmittingRef = useRef(false);
  const silencedRef = useRef(false);
  const pushToTalkSoundActiveRef = useRef(false);
  const reconcileRef = useRef<(() => void) | null>(null);

  const voice = normalizeVoiceInput(audioSettings);
  const previewPlaying = useSyncExternalStore(subscribeMicPreviewPlayback, getMicPreviewPlayback, () => false);
  const sidetoneVolume =
    voice.voiceFilterSidetone && !isDeafened && !previewPlaying ? voice.voiceFilterSidetoneVolume / 100 : 0;
  const sidetoneRef = useRef(sidetoneVolume);
  sidetoneRef.current = sidetoneVolume;
  const pushToTalkEnabled = voice.inputMode === "pushToTalk" && !!micTrack;
  const pushToTalkSoundsEnabled =
    pushToTalkEnabled && voice.pushToTalkSoundEnabled && voice.pushToTalkSoundVolume > 0 && !isDeafened;
  useEffect(() => {
    if (!pushToTalkSoundsEnabled || (!voice.pushToTalkKey && !localControl)) return;
    appAudio.preload("pushToTalkPress");
    appAudio.preload("pushToTalkRelease");
  }, [pushToTalkSoundsEnabled, voice.pushToTalkKey, localControl]);

  useEffect(() => {
    if (!pushToTalkSoundsEnabled) return;
    return () => {
      // Turning cues off or leaving a call must not leave a pending release.
      pushToTalkSoundActiveRef.current = false;
      appAudio.stop("pushToTalkPress");
      appAudio.stop("pushToTalkRelease");
    };
  }, [pushToTalkSoundsEnabled]);

  usePushToTalk(
    voice.pushToTalkKey,
    pushToTalkEnabled,
    (pressed) => {
      localControlLink.setActiveHold("talk", pressed);
      transmittingRef.current = pressed;
      processorRef.current?.setTransmitting(pressed);

      // Only the call owns these cues; the settings preview also listens to PTT.
      // Pair releases with accepted presses so a muted press stays silent.
      if (pressed) {
        if (!pushToTalkSoundsEnabled || !micTrack || micTrack.isMuted) return;
        pushToTalkSoundActiveRef.current = true;
        appAudio.stop("pushToTalkRelease");
        appAudio.play("pushToTalkPress", { interrupt: true, volume: voice.pushToTalkSoundVolume / 100 });
      } else if (pushToTalkSoundActiveRef.current) {
        pushToTalkSoundActiveRef.current = false;
        appAudio.stop("pushToTalkPress");
        if (pushToTalkSoundsEnabled)
          appAudio.play("pushToTalkRelease", { interrupt: true, volume: voice.pushToTalkSoundVolume / 100 });
      }
    },
    heldElsewhere.talk,
  );

  // Push to mute is the same held key the other way round, for voice activity:
  // down shuts the gate. Nobody else is told, as with a sentence the gate
  // holds back, and it makes no sound; the call panel shows you (setHeldMute),
  // and only while there is a gate for the key to shut.
  usePushToTalk(
    voice.pushToMuteKey,
    voice.inputMode === "voiceActivity" && !!micTrack,
    (pressed) => {
      localControlLink.setActiveHold("mute", pressed);
      silencedRef.current = pressed;
      processorRef.current?.setSilenced(pressed);
      setHeldMute(pressed && !!processorRef.current);
    },
    heldElsewhere.mute,
  );

  useEffect(() => {
    if (!micTrack || !context) return;
    let cancelled = false;
    let running = false;
    let revision = 0;
    let boundProcessor: MicProcessor | null = null;

    const bind = (processor: MicProcessor | null) => {
      if (boundProcessor === processor) return;
      boundProcessor?.setGateListener(undefined);
      boundProcessor?.setSidetone(0);
      boundProcessor = processor;
      processorRef.current = processor;
      if (processor) {
        processor.configure(desiredRef.current.config);
        processor.setMuted(micTrack.isMuted);
        processor.setTransmitting(transmittingRef.current);
        processor.setSilenced(silencedRef.current);
        processor.setGateListener(setLocalGate);
        processor.setSidetone(sidetoneRef.current);
      } else {
        setLocalGate(null);
      }
      setHeldMute(!!processor && silencedRef.current);
    };

    const reconcile = () => {
      if (cancelled) return;
      revision++;
      // Gates and RNNoise removal take effect immediately, including while a
      // capture or processor attachment is waiting on browser permissions.
      boundProcessor?.configure(desiredRef.current.config);
      if (running) return;
      running = true;
      void (async () => {
        try {
          while (!cancelled) {
            const applying = revision;
            try {
              const desired = desiredRef.current;
              const existing = micTrack.getProcessor();
              const ours = existing instanceof MicProcessor ? existing : null;
              if (needsMicProcessing(desired.config)) {
                if (ours) {
                  bind(ours);
                } else {
                  const processor = new MicProcessor(desired.config);
                  bind(processor);
                  // An initially raw microphone has never had a processor or
                  // AudioContext assigned to it.
                  micTrack.setAudioContext(context);
                  try {
                    await micTrack.setProcessor(processor);
                  } catch (error) {
                    processor.setGateListener(undefined);
                    processor.processedTrack?.stop();
                    await processor.destroy();
                    if (!cancelled) bind(null);
                    throw error;
                  }
                }
              } else {
                bind(null);
                if (ours) await micTrack.stopProcessor();
              }
              if (cancelled) break;
              // An attachment/removal may have completed after another mode
              // was selected. Reconcile that before recapturing anything.
              if (applying !== revision) continue;

              // A newly published microphone may have started capturing under
              // an older setting. Inspect its actual source constraints rather
              // than assuming it already matches the current selection.
              const capture = desiredRef.current.captureOptions;
              if (captureKey(micTrack.constraints, true) !== captureKey(capture, true)) {
                await micTrack.restartTrack(capture);
              }
            } catch (error) {
              if (!cancelled) {
                console.error("[voice] could not apply microphone settings:", error);
                // A push-to-talk chain that failed must not leave an open mic.
                if (desiredRef.current.config.pushToTalk) {
                  await micTrack.mute().catch(() => {});
                }
              }
            }
            // A failure is not recorded as success. A subsequent settings
            // change or device restart will compare the source again.
            if (applying === revision) break;
          }
        } finally {
          running = false;
        }
      })();
    };

    reconcileRef.current = reconcile;
    const updateMuted = () => processorRef.current?.setMuted(micTrack.isMuted);
    micTrack.on(TrackEvent.Muted, updateMuted);
    micTrack.on(TrackEvent.Unmuted, updateMuted);
    // Device switches also restart the source; check that they did not retain
    // capture settings from an earlier in-flight suppression change.
    micTrack.on(TrackEvent.Restarted, reconcile);
    // A previous bridge may have unmounted while attaching a processor. Its
    // completion must still be reconciled with this bridge's current settings.
    micTrack.on(TrackEvent.TrackProcessorUpdate, reconcile);
    reconcile();

    return () => {
      cancelled = true;
      micTrack.off(TrackEvent.Restarted, reconcile);
      micTrack.off(TrackEvent.TrackProcessorUpdate, reconcile);
      micTrack.off(TrackEvent.Muted, updateMuted);
      micTrack.off(TrackEvent.Unmuted, updateMuted);
      if (reconcileRef.current === reconcile) reconcileRef.current = null;
      boundProcessor?.setGateListener(undefined);
      boundProcessor?.setSidetone(0);
      if (processorRef.current === boundProcessor) processorRef.current = null;
      setLocalGate(null);
      setHeldMute(false);
    };
  }, [micTrack, context]);

  useEffect(() => {
    reconcileRef.current?.();
  }, [config, desiredCaptureKey]);

  useEffect(() => {
    processorRef.current?.setSidetone(sidetoneVolume);
  }, [sidetoneVolume]);

  return null;
}
