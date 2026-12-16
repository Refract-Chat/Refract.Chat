import { Track, type AudioProcessorOptions, type TrackProcessor } from "livekit-client";
import { createVoiceDenoiser, type VoiceDenoiser } from "./voiceDenoiser";

import gateWorkletUrl from "./voiceGate.worklet.js?url";
import {
  getDenoiseFailure,
  reportDenoiseFailure,
  subscribeDenoiseFailure,
  type MicProcessingConfig,
} from "./micProcessorState";
import { withAudioContext } from "./processorOptions";
import {
  createVoiceFilterGraph,
  getVoiceFilterFailure,
  normalizeVoiceFilter,
  normalizeVoiceFilterOptions,
  reportVoiceFilterFailure,
  subscribeVoiceFilterFailure,
  type VoiceFilterGraph,
} from "./voiceFilters";

export {
  getDenoiseFailure,
  RNNOISE_SAMPLE_RATE,
  subscribeDenoiseFailure,
  type MicProcessingConfig,
} from "./micProcessorState";

const GATE_PROCESSOR = "refract-voice-gate";

const loadedModules = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

/** A worklet module is loaded into a context once; a failed load can be tried again. */
export function addModuleOnce(context: BaseAudioContext, url: string): Promise<void> {
  const modules = loadedModules.get(context) ?? new Map<string, Promise<void>>();
  loadedModules.set(context, modules);
  let loading = modules.get(url);
  if (!loading) {
    loading = context.audioWorklet.addModule(url);
    modules.set(url, loading);
    loading.catch(() => modules.delete(url));
  }
  return loading;
}

/** what the gate reports while metering */
export type LevelListener = (db: number, open: boolean, threshold: number | null) => void;

/**
 * The microphone chain: RNNoise, then the input volume, then a gate for voice
 * activity, push to talk and push to mute.
 *
 *   mic -> [RNNoise] -> gain -> [character filter] -> gate -> published track
 * The gate meters ordinary voice; RNNoise speech probability follows the filter delay.
 *
 * It is a livekit track processor, so the call publishes its output in place of
 * the raw microphone, and the settings screen runs one on its own for the mic
 * test, so what you hear there is what the call sends. Livekit hands it the
 * call's AudioContext, so this adds nodes to a graph the call already runs
 * rather than starting a second one.
 *
 * Processing can change on a running chain through configure(); browser-level
 * suppression is changed separately by recapturing the microphone.
 */
export class MicProcessor implements TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  readonly name = "refract-mic";

  /** the track livekit publishes in place of the raw microphone */
  processedTrack?: MediaStreamTrack;

  private config: MicProcessingConfig;
  private transmitting = false;
  private silenced = false;
  private muted = false;
  private levelListener?: LevelListener;
  private gateListener?: (open: boolean) => void;
  /** the gate's last report; false until it has made one */
  private gateOpen = false;

  private context?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private denoiser?: VoiceDenoiser;
  private speechDelay?: DelayNode;
  private unsubscribeDenoiseFailure?: () => void;
  private gainNode?: GainNode;
  private gate?: AudioWorkletNode;
  private destination?: MediaStreamAudioDestinationNode;
  private sidetoneVolume = 0;
  private sidetone?: GainNode;
  private filter?: VoiceFilterGraph;
  private referenceDelay?: DelayNode;
  private filterLoading?: { generation: number; promise: Promise<void> };
  private unsubscribeFilterFailure?: () => void;

  /** bumped by every rebuild, so a slow RNNoise load cannot land on a newer graph */
  private generation = 0;
  private denoiserLoading?: { generation: number; promise: Promise<void> };

  constructor(config: MicProcessingConfig) {
    this.config = { ...config };
  }

  async init(opts: AudioProcessorOptions): Promise<void> {
    const generation = ++this.generation;
    this.disconnect();

    const context = opts.audioContext;
    this.context = context;

    // A context the autoplay policy left suspended passes no samples at all,
    // so leaving it would publish silence rather than the microphone. Not
    // waited for: without a gesture it only settles on the next one, and the
    // microphone is published after this returns, so waiting would hold up
    // joining rather than just the sound.
    if (context.state === "suspended") {
      void context.resume().catch(() => {
        /* the call's own resume-on-gesture handling picks this up */
      });
    }

    await addModuleOnce(context, gateWorkletUrl);
    // A restart or teardown may have happened while the worklet was loading.
    if (generation !== this.generation) return;

    this.source = context.createMediaStreamSource(new MediaStream([opts.track]));
    this.gainNode = context.createGain();
    this.gainNode.gain.value = this.config.gain;
    this.gate = new AudioWorkletNode(context, GATE_PROCESSOR, {
      numberOfInputs: 3,
      processorOptions: {
        ...this.gateConfig(),
        transmitting: this.transmitting,
        silenced: this.silenced,
        muted: this.muted,
      },
    });
    this.gate.port.onmessage = ({ data }) => {
      if (data?.type === "level") this.levelListener?.(data.db, data.open, data.threshold);
      else if (data?.type === "gate" && (data.open === true) !== this.gateOpen) {
        this.gateOpen = data.open === true;
        this.gateListener?.(this.gateOpen);
      }
    };
    if (this.levelListener) this.gate.port.postMessage({ type: "meter", on: true });
    this.destination = context.createMediaStreamDestination();

    this.gainNode.connect(this.gate).connect(this.destination);
    this.source.connect(this.gainNode);
    this.processedTrack = this.destination.stream.getAudioTracks()[0];
    this.unsubscribeFilterFailure = subscribeVoiceFilterFailure(() => this.stopFilter());
    this.unsubscribeDenoiseFailure = subscribeDenoiseFailure(() => this.stopDenoiser());

    // Waited for, so a new microphone goes out denoised from the start. A
    // failure is reported and the chain carries on without it.
    if (this.config.denoise) await this.startDenoiser(generation);
    if (normalizeVoiceFilter(this.config.voiceFilter) !== "off") await this.startFilter(generation);
  }

  /**
   * livekit calls this when the underlying microphone is replaced - a device
   * switch, or a new noise suppression setting - and leaves out the call's
   * AudioContext, which used to throw and leave the microphone silent. The
   * chain is rebuilt in the context it was started in.
   */
  async restart(opts: AudioProcessorOptions): Promise<void> {
    await this.init(withAudioContext(opts, this.context));
  }

  async destroy(): Promise<void> {
    this.generation++;
    this.disconnect();
    // stopping processedTrack is livekit's job in stopProcessor, and doing it
    // here as well would stop a track it is about to read
    this.processedTrack = undefined;
  }

  /** Apply new settings to a running chain without rebuilding it. */
  configure(config: MicProcessingConfig): void {
    this.config = { ...config };
    if (!this.context) return;

    // ramped rather than assigned: a step change in gain is audible as a click
    this.gainNode?.gain.setTargetAtTime(config.gain, this.context.currentTime, 0.02);
    this.gate?.port.postMessage({ type: "config", ...this.gateConfig() });

    if (config.denoise && !this.denoiser) void this.startDenoiser(this.generation);
    else if (!config.denoise && this.denoiser) this.stopDenoiser();
    const selected = normalizeVoiceFilter(config.voiceFilter);
    if (selected === "off") this.stopFilter();
    else if (this.filter)
      this.filter.configure(normalizeVoiceFilterOptions(config.voiceFilterOptions, config.voiceFilter));
    else void this.startFilter(this.generation);
  }

  /** push to talk pressed or released; ignored unless the config asks for push to talk */
  setTransmitting(on: boolean): void {
    this.transmitting = on;
    this.gate?.port.postMessage({ type: "transmit", on });
  }

  /** push to mute pressed or released; ignored unless the config asks for push to mute */
  setSilenced(on: boolean): void {
    this.silenced = on;
    this.gate?.port.postMessage({ type: "silence", on });
  }

  /** A downstream mute also blocks samples buffered inside an effect. */
  setMuted(on: boolean): void {
    this.muted = on;
    this.gate?.port.postMessage({ type: "mute", on });
  }

  /** Call-owned monitoring after the final mute/PTT gate, on the call's output device. */
  setSidetone(volume: number): void {
    this.sidetoneVolume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0;
    this.updateSidetone();
  }

  private updateSidetone(): void {
    const context = this.context;
    const gate = this.gate;
    // Loading, Off and failed filters must never monitor the raw fallback.
    const volume = this.filter ? this.sidetoneVolume : 0;
    if (!context || !gate || volume === 0) {
      if (this.sidetone) {
        this.sidetone.gain.cancelScheduledValues(context?.currentTime ?? 0);
        this.sidetone.gain.value = 0;
        gate?.disconnect(this.sidetone);
        this.sidetone.disconnect();
        this.sidetone = undefined;
      }
      return;
    }
    if (!this.sidetone) {
      this.sidetone = context.createGain();
      this.sidetone.gain.value = 0;
      gate.connect(this.sidetone).connect(context.destination);
    }
    this.sidetone.gain.setTargetAtTime(volume, context.currentTime, 0.02);
  }

  get filtering(): boolean {
    return !!this.filter;
  }

  get filterLatencyMs(): number {
    return (this.filter?.latency ?? 0) * 1000;
  }

  /**
   * Report the level going into the gate, in dBFS, about 20 times a second,
   * with whether it is getting through and the threshold it is held to.
   */
  setLevelListener(listener: LevelListener | undefined): void {
    this.levelListener = listener;
    this.gate?.port.postMessage({ type: "meter", on: !!listener });
  }

  /**
   * Hear whenever the gate opens or closes: whether this microphone is
   * transmitting. Called straight away with where it stands now.
   */
  setGateListener(listener: ((open: boolean) => void) | undefined): void {
    this.gateListener = listener;
    listener?.(this.gateOpen);
  }

  /** whether RNNoise is actually in the chain right now */
  get denoising(): boolean {
    return !!this.denoiser;
  }

  /** Includes analysis/lookahead and frame buffering, before optional effects. */
  get denoiseLatencyMs(): number {
    return this.denoiser?.latencyMs ?? 0;
  }

  private gateConfig() {
    return {
      threshold: this.config.threshold,
      pushToTalk: this.config.pushToTalk,
      pushToMute: this.config.pushToMute === true,
      releaseDelayMs: this.config.releaseDelayMs,
      inputDelayMs: this.denoiseLatencyMs + this.filterLatencyMs,
    };
  }

  private startFilter(generation: number): Promise<void> {
    const context = this.context;
    if (!context || !this.gainNode || this.filter || getVoiceFilterFailure()) return Promise.resolve();
    if (this.filterLoading?.generation === generation) return this.filterLoading.promise;
    const promise = (async () => {
      try {
        const isCurrent = () =>
          generation === this.generation && normalizeVoiceFilter(this.config.voiceFilter) !== "off";
        const filter = await createVoiceFilterGraph(
          context,
          (error) => {
            if (isCurrent()) reportVoiceFilterFailure(error);
          },
          isCurrent,
        );
        const selected = normalizeVoiceFilter(this.config.voiceFilter);
        if (generation !== this.generation || selected === "off" || !this.gainNode || getVoiceFilterFailure()) {
          filter.destroy();
          return;
        }
        this.filter = filter;
        this.referenceDelay = context.createDelay(0.5);
        this.referenceDelay.delayTime.value = filter.latency;
        filter.configure(normalizeVoiceFilterOptions(this.config.voiceFilterOptions, this.config.voiceFilter));
        this.wireFilter();
      } catch (error) {
        if (generation === this.generation && normalizeVoiceFilter(this.config.voiceFilter) !== "off") {
          reportVoiceFilterFailure(error);
        }
      } finally {
        if (this.filterLoading?.generation === generation) this.filterLoading = undefined;
      }
    })();
    this.filterLoading = { generation, promise };
    return promise;
  }

  private wireFilter(): void {
    if (!this.gainNode || !this.gate) return;
    this.gainNode.disconnect();
    this.referenceDelay?.disconnect();
    if (this.filter && this.referenceDelay) {
      this.gainNode.connect(this.filter.input);
      this.filter.output.connect(this.gate, 0, 0);
      this.gainNode.connect(this.referenceDelay).connect(this.gate, 0, 1);
    } else this.gainNode.connect(this.gate);
    this.wireSpeech();
    this.gate.port.postMessage({ type: "config", ...this.gateConfig() });
    this.updateSidetone();
  }

  private stopFilter(): void {
    this.filter?.destroy();
    this.filter = undefined;
    this.referenceDelay?.disconnect();
    this.referenceDelay = undefined;
    this.wireFilter();
  }

  private startDenoiser(generation: number): Promise<void> {
    const context = this.context;
    if (!context || !this.source || this.denoiser || getDenoiseFailure()) return Promise.resolve();
    if (this.denoiserLoading?.generation === generation) return this.denoiserLoading.promise;

    // A replacement graph must await its own node, even if an older graph is
    // still loading the shared model. The old request may only clean up itself.
    const promise = (async () => {
      try {
        const isCurrent = () => generation === this.generation && this.config.denoise && !getDenoiseFailure();
        const denoiser = await createVoiceDenoiser(
          context,
          (error) => {
            if (isCurrent()) reportDenoiseFailure(error);
          },
          isCurrent,
        );
        if (!isCurrent() || !this.source) {
          denoiser.destroy();
          return;
        }
        this.denoiser = denoiser;
        this.wire();
      } catch (error) {
        if (generation === this.generation && this.config.denoise) reportDenoiseFailure(error);
      } finally {
        if (this.denoiserLoading?.generation === generation) this.denoiserLoading = undefined;
      }
    })();
    this.denoiserLoading = { generation, promise };
    return promise;
  }

  /** connect the source to the rest of the chain, through RNNoise when it is running */
  private wire(): void {
    if (!this.source || !this.gainNode) return;
    this.source.disconnect();
    if (this.denoiser) {
      this.source.connect(this.denoiser.node);
      this.denoiser.node.connect(this.gainNode, 0, 0);
    } else {
      this.source.connect(this.gainNode);
    }
    this.wireSpeech();
    this.gate?.port.postMessage({ type: "config", ...this.gateConfig() });
  }

  /** Probability travels as audio so hidden tabs cannot delay gate decisions. */
  private wireSpeech(): void {
    this.speechDelay?.disconnect();
    if (this.speechDelay && this.denoiser) {
      try {
        this.denoiser.node.disconnect(this.speechDelay, 1, 0);
      } catch {
        /* graph already rewired */
      }
    }
    this.speechDelay = undefined;
    if (!this.denoiser || !this.gate) return;
    this.speechDelay = this.context!.createDelay(0.5);
    this.speechDelay.delayTime.value = this.filterLatencyMs / 1000;
    this.denoiser.node.connect(this.speechDelay, 1, 0);
    this.speechDelay.connect(this.gate, 0, 2);
  }

  private stopDenoiser(): void {
    this.denoiser?.destroy();
    this.denoiser = undefined;
    this.wire();
  }

  private disconnect(): void {
    this.unsubscribeDenoiseFailure?.();
    this.unsubscribeDenoiseFailure = undefined;
    this.speechDelay?.disconnect();
    this.speechDelay = undefined;
    this.unsubscribeFilterFailure?.();
    this.unsubscribeFilterFailure = undefined;
    this.filter?.destroy();
    this.filter = undefined;
    this.referenceDelay?.disconnect();
    this.referenceDelay = undefined;
    this.sidetone?.disconnect();
    this.sidetone = undefined;
    if (this.gateOpen) {
      this.gateOpen = false;
      this.gateListener?.(false);
    }
    this.source?.disconnect();
    this.denoiser?.destroy();
    this.gainNode?.disconnect();
    if (this.gate) {
      this.gate.port.onmessage = null;
      this.gate.port.postMessage({ type: "destroy" });
      this.gate.port.close();
      this.gate.disconnect();
    }
    this.destination?.disconnect();
    this.source = undefined;
    this.denoiser = undefined;
    this.gainNode = undefined;
    this.gate = undefined;
    this.destination = undefined;
  }
}
