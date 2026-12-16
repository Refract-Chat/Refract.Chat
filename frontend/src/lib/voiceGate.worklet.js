/* global AudioWorkletProcessor, registerProcessor, sampleRate */

/**
 * The gate at the end of the microphone chain: voice activity, push to talk
 * and push to mute. It decides when you are transmitting, and says so, which
 * is what the speaking ring around you shows.
 *
 * It runs on the audio thread rather than being driven from the page, because
 * the page is exactly what stops running on time once someone tabs away to a
 * game: timers in a hidden tab are throttled to once a second, which would hold
 * a gate open (or shut) for whole sentences.
 *
 * Plain JavaScript loaded through `?url`, since a worklet is fetched as its own
 * module and a TypeScript one would not be compiled for the build.
 *
 * threshold is a level in dBFS, "auto" to follow the background noise, or null
 * to send everything.
 *
 * Push to mute is push to talk the other way round: under voice activity, its
 * key shuts the gate for as long as it is held. It is never on with push to
 * talk, whose key already decides.
 *
 * Messages in:
 *   { type: "config", threshold: number | "auto" | null, pushToTalk: boolean, pushToMute: boolean,
 *     releaseDelayMs: number }
 *   { type: "transmit", on: boolean }   push to talk pressed or released
 *   { type: "silence", on: boolean }    push to mute pressed or released
 *   { type: "meter", on: boolean }      start or stop level reports
 *   { type: "destroy" }                 let the processor end with its node
 * Messages out:
 *   { type: "gate", open: boolean }     whenever the gate opens or closes
 *   { type: "level", db: number, open: boolean, threshold: number | null }   while metering
 */

/** how long the gate stays open after the level drops, so it does not chop between words */
const HOLD_SECONDS = 0.25;
/** how quickly the level envelope falls once the sound stops */
const ENVELOPE_RELEASE_SECONDS = 0.05;
/** gain ramps: fast to open so the first syllable is not clipped, slower to close so it does not click */
const OPEN_SECONDS = 0.002;
const CLOSE_SECONDS = 0.025;
/** how often levels are reported while metering */
const METER_SECONDS = 0.05;
/** reported instead of -Infinity for digital silence */
const FLOOR_DB = -100;

/**
 * The automatic threshold sits this far above the background noise, which is
 * the quietest the room has been over the last few seconds: speech always has
 * gaps between words, so the minimum over a window that long is the room, not
 * the voice.
 */
const AUTO_MARGIN_DB = 12;
const NOISE_SLOT_SECONDS = 0.5;
const NOISE_SLOTS = 6;
/** never so low that a breath opens it, nor so high that ordinary speech cannot */
const AUTO_MIN_DB = -65;
const AUTO_MAX_DB = -30;
/**
 * Digital silence - a muted or just-started microphone - is not background
 * noise, and counting it would leave the threshold at its floor for seconds
 * after, letting the room through.
 */
const SILENCE_DB = -95;
// RNNoise supplies speech probability on input 2, already timed to its output.
// Hysteresis and the existing hold preserve quiet consonants and word endings.
const SPEECH_OPEN = 0.65;
const SPEECH_CLOSE = 0.35;
const SPEECH_MIN_DB = -80;

const coefficient = (seconds) => 1 - Math.exp(-1 / (seconds * sampleRate));
const toDb = (value) => (value > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(value)) : FLOOR_DB);

class VoiceGateProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const initial = options.processorOptions || {};

    this.threshold = null;
    this.auto = false;
    this.pushToTalk = false;
    this.pushToMute = false;
    this.silenced = false;
    this.releaseDelayFrames = 0;
    this.inputDelayFrames = 0;
    this.openRemaining = 0;
    this.applyConfig(initial);
    // a push to talk gate starts shut unless the key is already down
    this.transmitting = initial.transmitting === true;
    // and a push to mute one starts shut if its key is
    this.silenced = initial.silenced === true;
    this.muted = initial.muted === true;
    if (this.transmitting) this.openRemaining = this.inputDelayFrames;
    this.releaseRemaining = 0;

    this.holdFrames = Math.round(HOLD_SECONDS * sampleRate);
    this.holdRemaining = 0;
    this.envelope = 0;
    this.envelopeDecay = Math.exp(-128 / (ENVELOPE_RELEASE_SECONDS * sampleRate));
    this.openCoefficient = coefficient(OPEN_SECONDS);
    this.closeCoefficient = coefficient(CLOSE_SECONDS);

    this.noiseSlotFrames = Math.round(NOISE_SLOT_SECONDS * sampleRate);
    this.noiseSlotRemaining = this.noiseSlotFrames;
    this.noiseSlotMin = Infinity;
    this.noiseSlots = [];

    // starts shut and opens on the first loud block, like any other opening
    this.gain = 0;
    this.lastOpen = null;

    this.alive = true;
    this.metering = false;
    this.meterFrames = Math.round(METER_SECONDS * sampleRate);
    this.meterRemaining = this.meterFrames;
    this.meterPeak = 0;

    this.port.onmessage = ({ data }) => {
      if (!data || typeof data !== "object") return;
      if (data.type === "config") this.applyConfig(data);
      else if (data.type === "transmit") this.setTransmitting(data.on === true);
      else if (data.type === "silence") this.setSilenced(data.on === true);
      else if (data.type === "mute") {
        this.muted = data.on === true;
        this.gain = 0;
        this.openRemaining = this.inputDelayFrames;
        this.holdRemaining = 0;
      } else if (data.type === "meter") this.metering = data.on === true;
      else if (data.type === "destroy") this.alive = false;
    };
  }

  applyConfig({ threshold, pushToTalk, pushToMute, releaseDelayMs, inputDelayMs }) {
    this.auto = threshold === "auto";
    this.threshold = typeof threshold === "number" && Number.isFinite(threshold) ? threshold : null;
    const wasPushToTalk = this.pushToTalk;
    this.pushToTalk = pushToTalk === true;
    const wasPushToMute = this.pushToMute;
    this.pushToMute = pushToMute === true && !this.pushToTalk;
    // with no key left to let go of, nothing may stay shut on its account
    if (wasPushToMute && !this.pushToMute) this.silenced = false;
    this.releaseDelayFrames = Math.max(0, Math.round(((Number(releaseDelayMs) || 0) / 1000) * sampleRate));
    const delay = Math.max(0, Math.round(((Number(inputDelayMs) || 0) / 1000) * sampleRate));
    if (delay !== this.inputDelayFrames) {
      this.inputDelayFrames = delay;
      this.openRemaining = delay;
      this.gain = 0;
    }
    // switching to push to talk must not leave the gate open until the next key press
    if (this.pushToTalk && !wasPushToTalk) {
      this.transmitting = false;
      this.releaseRemaining = 0;
    }
  }

  setTransmitting(on) {
    if (on === this.transmitting) return;
    this.transmitting = on;
    // the tail of the last word is still coming out of the mic when the key comes up
    this.releaseRemaining = on ? 0 : this.releaseDelayFrames + this.inputDelayFrames;
    this.openRemaining = on ? this.inputDelayFrames : 0;
  }

  setSilenced(on) {
    if (on === this.silenced) return;
    this.silenced = on;
    // what was said with the key down is still coming through the chain when it comes up
    if (!on && this.pushToMute) this.openRemaining = this.inputDelayFrames;
  }

  /** the background noise level: the quietest the last few seconds have been */
  noiseFloor() {
    let floor = this.noiseSlotMin;
    for (const slot of this.noiseSlots) floor = Math.min(floor, slot);
    return Number.isFinite(floor) ? floor : FLOOR_DB;
  }

  /** the level the gate opens at right now, or null when nothing is held back by level */
  currentThreshold(speechAware = false) {
    if (this.auto && speechAware) return SPEECH_MIN_DB;
    if (this.auto) return Math.min(AUTO_MAX_DB, Math.max(AUTO_MIN_DB, this.noiseFloor() + AUTO_MARGIN_DB));
    return this.threshold;
  }

  trackNoise(db, frames) {
    if (db > SILENCE_DB) this.noiseSlotMin = Math.min(this.noiseSlotMin, db);
    this.noiseSlotRemaining -= frames;
    if (this.noiseSlotRemaining > 0) return;
    // a slot that was all silence says nothing about the room
    if (Number.isFinite(this.noiseSlotMin)) this.noiseSlots.push(this.noiseSlotMin);
    if (this.noiseSlots.length > NOISE_SLOTS) this.noiseSlots.shift();
    this.noiseSlotMin = Infinity;
    this.noiseSlotRemaining = this.noiseSlotFrames;
  }

  process(inputs, outputs) {
    // returning true keeps a processor running for as long as its node might
    // be used; once the chain is torn down, nothing will
    if (!this.alive) return false;

    const input = inputs[0];
    const output = outputs[0];
    const frames = output[0] ? output[0].length : 128;

    if (!input || input.length === 0) {
      for (const channel of output) channel.fill(0);
      return true;
    }

    // block level: the loudest channel's RMS, followed by an envelope that
    // rises at once and falls away smoothly
    let peakRms = 0;
    // Effects can change loudness; make sensitivity decisions from the original
    // voice, delayed to match the effect so the gate keeps the word endings.
    const reference = inputs[1]?.length ? inputs[1] : input;
    for (const channel of reference) {
      let sum = 0;
      for (let i = 0; i < channel.length; i++) sum += channel[i] * channel[i];
      peakRms = Math.max(peakRms, Math.sqrt(sum / channel.length));
    }
    this.envelope = Math.max(peakRms, this.envelope * this.envelopeDecay);
    const db = toDb(this.envelope);
    this.trackNoise(db, frames);

    const speech = inputs[2]?.[0];
    const speechAware = this.auto && !this.pushToTalk && !!speech;
    const threshold = this.currentThreshold(speechAware);
    let probability = 0;
    if (speechAware) {
      for (let i = 0; i < speech.length; i++) probability = Math.max(probability, speech[i]);
    }
    const loud =
      threshold !== null &&
      db >= threshold &&
      (!speechAware || probability >= (this.holdRemaining > 0 ? SPEECH_CLOSE : SPEECH_OPEN));
    if (loud) this.holdRemaining = this.holdFrames;
    else if (this.holdRemaining > 0) this.holdRemaining -= frames;
    if (!this.transmitting && this.releaseRemaining > 0) this.releaseRemaining -= frames;

    const waiting = this.openRemaining > 0;
    if (waiting) this.openRemaining = Math.max(0, this.openRemaining - frames);
    const silenced = this.pushToMute && this.silenced;
    const talking =
      !this.muted && !silenced && !waiting && (!this.pushToTalk || this.transmitting || this.releaseRemaining > 0);
    const open = talking && (threshold === null || loud || this.holdRemaining > 0);

    if (open !== this.lastOpen) {
      this.lastOpen = open;
      this.port.postMessage({ type: "gate", open });
    }

    if (this.muted || waiting) this.gain = 0;
    const target = open ? 1 : 0;
    // push to mute shuts as fast as the gate opens: what it was pressed for comes next
    const rate = target > this.gain || silenced ? this.openCoefficient : this.closeCoefficient;
    for (let c = 0; c < output.length; c++) {
      const source = input[c] || input[0];
      const destination = output[c];
      let gain = this.gain;
      for (let i = 0; i < destination.length; i++) {
        gain += (target - gain) * rate;
        destination[i] = source[i] * gain;
      }
      if (c === output.length - 1) this.gain = gain;
    }
    // the ramp only approaches zero; land on it, so a shut gate sends true silence
    if (target === 0 && this.gain < 1e-4) this.gain = 0;

    if (this.metering) {
      this.meterPeak = Math.max(this.meterPeak, this.envelope);
      this.meterRemaining -= frames;
      if (this.meterRemaining <= 0) {
        this.port.postMessage({ type: "level", db: toDb(this.meterPeak), open, threshold });
        this.meterPeak = 0;
        this.meterRemaining = this.meterFrames;
      }
    }

    return true;
  }
}

registerProcessor("refract-voice-gate", VoiceGateProcessor);
