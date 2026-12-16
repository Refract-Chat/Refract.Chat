/* global AudioWorkletProcessor, registerProcessor */

/** Test-only RMS measurement: count rendered samples, not page-timer snapshots. */
class RegressionVoiceMeter extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.remaining = processorOptions.frames;
    this.warmup = processorOptions.warmupFrames;
    this.sum = 0;
    this.samples = 0;
    this.started = false;
    this.inputSeen = false;
    this.reportProgress = processorOptions.reportProgress === true;
  }

  process(inputs, outputs) {
    // Keep the graph rendering without playing the fixture signal through speakers.
    for (const channel of outputs[0] ?? []) channel.fill(0);
    const channels = inputs[0];
    if (!this.started) {
      this.started = true;
      if (this.reportProgress) this.port.postMessage({ type: "started", channels: channels?.length ?? 0 });
    }
    // An absent source is not evidence of successfully suppressed microphone audio.
    if (!channels?.length || !channels[0].length) return true;
    if (!this.inputSeen) {
      this.inputSeen = true;
      if (this.reportProgress) this.port.postMessage({ type: "input", channels: channels.length });
    }
    const skip = Math.min(this.warmup, channels[0].length);
    this.warmup -= skip;
    const frames = Math.min(this.remaining, channels[0].length - skip);
    for (const channel of channels) {
      for (let index = skip; index < skip + frames; index++) this.sum += channel[index] * channel[index];
      this.samples += frames;
    }
    this.remaining -= frames;
    if (this.remaining > 0) return true;
    this.port.postMessage({ type: "measurement", sum: this.sum, samples: this.samples });
    return false;
  }
}

registerProcessor("regression-voice-meter", RegressionVoiceMeter);
