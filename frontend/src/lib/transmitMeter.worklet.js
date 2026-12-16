/* global AudioWorkletProcessor, registerProcessor, sampleRate */

/**
 * Whether someone's incoming audio has anything in it: what lights their
 * speaking ring (hooks/useTransmitting). One runs on each remote microphone
 * track, on the audio thread, and posts only when the answer changes - the
 * page does no polling and no sums while a call is up, and a hidden tab's
 * throttled timers cannot hold a ring lit.
 *
 * A shut gate on the sender's side sends true silence, so anything above
 * HEARD_DB is them talking; the ring stays lit HOLD_SECONDS after the audio
 * stops, like the sender's own gate hold.
 *
 * Plain JavaScript loaded through `?url`, like the other worklets.
 *
 * Messages in:
 *   { type: "destroy" }            let the processor end with its node
 * Messages out:
 *   { type: "heard", on: boolean }  whenever it starts or stops hearing them
 */

const HEARD_DB = -65;
const HOLD_SECONDS = 0.3;

const HEARD_POWER = Math.pow(10, HEARD_DB / 10);

class TransmitMeterProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.holdFrames = Math.round(HOLD_SECONDS * sampleRate);
    this.holdRemaining = 0;
    this.heard = false;
    this.alive = true;
    this.port.onmessage = ({ data }) => {
      if (data && data.type === "destroy") this.alive = false;
    };
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    let sum = 0;
    if (channel) for (let index = 0; index < channel.length; index++) sum += channel[index] * channel[index];
    // mean power against the threshold's, which spares a square root and a log per block;
    // no input at all (the track ended) is silence, and lets the hold run out
    if (channel && channel.length > 0 && sum / channel.length > HEARD_POWER) this.holdRemaining = this.holdFrames;
    else this.holdRemaining = Math.max(0, this.holdRemaining - (channel ? channel.length : 128));
    const heard = this.holdRemaining > 0;
    if (heard !== this.heard) {
      this.heard = heard;
      this.port.postMessage({ type: "heard", on: heard });
    }
    return this.alive;
  }
}

registerProcessor("transmit-meter", TransmitMeterProcessor);
