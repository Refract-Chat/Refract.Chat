/* global AudioWorkletProcessor, registerProcessor, sampleRate */
import { APP_AUDIO_PROCESSOR } from "../../../electron/src/shared/desktopProtocol.ts";

/**
 * Plays one app's sound, as the desktop app captures it, into the track a
 * screen share publishes (lib/appAudio.ts). The sound arrives on a
 * MessagePort straight from the capture process, so it never waits on the
 * page's own thread.
 *
 * It comes in blocks, in bursts, on a clock that drifts from this one, so it
 * is queued: playback starts once a little has queued, running dry plays
 * silence until the queue has refilled, and a queue grown too long drops its
 * oldest sound so the delay stays short.
 *
 * Bundled through `?worker&url` so shared protocol imports are included. The
 * queue is exported for the unit tests, which load this file outside a
 * worklet.
 *
 * Messages in:
 *   { type: "source", port: MessagePort }   where the sound arrives, as
 *       { channels: number, sampleRate: number, samples: Float32Array }   interleaved
 *   { type: "destroy" }                      let the processor end with its node
 */

/** queued before playback starts, and again after running dry, so a late block does not click */
export const START_SECONDS = 0.04;
/** the most that may queue before the oldest sound is dropped */
export const MAX_SECONDS = 0.2;
const MAX_CHANNELS = 32;

/** the captured sound waiting to play, in two channels */
export class SoundQueue {
  constructor(rate) {
    this.rate = rate;
    this.startFrames = Math.round(rate * START_SECONDS);
    this.maxFrames = Math.round(rate * MAX_SECONDS);
    this.capacity = this.maxFrames * 2;
    this.left = new Float32Array(this.capacity);
    this.right = new Float32Array(this.capacity);
    this.read = 0;
    this.size = 0;
    this.playing = false;
  }

  /**
   * Queue a block, refusing one at another rate or malformed. A mono block
   * plays in both channels; channels past the second are left out.
   */
  push(block) {
    if (!block || !(block.samples instanceof Float32Array) || block.sampleRate !== this.rate) return false;
    const { channels, samples } = block;
    if (!Number.isInteger(channels) || channels < 1 || channels > MAX_CHANNELS) return false;
    const frames = Math.floor(samples.length / channels);
    for (let frame = 0; frame < frames; frame++) {
      if (this.size === this.capacity) this.drop(1);
      const at = (this.read + this.size) % this.capacity;
      const first = samples[frame * channels];
      this.left[at] = first;
      this.right[at] = channels > 1 ? samples[frame * channels + 1] : first;
      this.size++;
    }
    if (this.size > this.maxFrames) this.drop(this.size - this.startFrames);
    return true;
  }

  /** fill one quantum of both channels, with silence while starting or once run dry; returns the frames played */
  pull(left, right) {
    if (!this.playing && this.size >= this.startFrames) this.playing = true;
    const frames = this.playing ? Math.min(this.size, left.length) : 0;
    for (let index = 0; index < frames; index++) {
      const at = (this.read + index) % this.capacity;
      left[index] = this.left[at];
      right[index] = this.right[at];
    }
    left.fill(0, frames);
    right.fill(0, frames);
    this.drop(frames);
    if (frames < left.length) this.playing = false;
    return frames;
  }

  drop(frames) {
    this.read = (this.read + frames) % this.capacity;
    this.size -= frames;
  }
}

const Processor = globalThis.AudioWorkletProcessor ?? class {};

class AppAudioPlayer extends Processor {
  constructor() {
    super();
    this.queue = new SoundQueue(sampleRate);
    this.alive = true;
    this.source = null;
    this.port.onmessage = ({ data }) => {
      if (data?.type === "source" && data.port) {
        this.source?.close();
        this.source = data.port;
        this.source.onmessage = ({ data: block }) => this.queue.push(block);
      } else if (data?.type === "destroy") {
        this.alive = false;
        this.source?.close();
        this.source = null;
      }
    };
  }

  process(_inputs, outputs) {
    const [output] = outputs;
    if (output?.length) this.queue.pull(output[0], output[1] ?? output[0]);
    return this.alive;
  }
}

if (typeof registerProcessor === "function") registerProcessor(APP_AUDIO_PROCESSOR, AppAudioPlayer);
