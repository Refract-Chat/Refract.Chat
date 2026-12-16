/**
 * Bridge Web Audio blocks to RNNoise's 480-sample PCM frames. Reading before
 * writing gives exactly one frame of adapter delay, with no variable queue or
 * per-block allocations. RNNoise itself adds two frames of analysis/lookahead.
 */
export const DENOISE_FRAME_SIZE = 480;
export const DENOISE_LATENCY_MS = 30;

export class DenoiseFrames {
  constructor(engine, maxChannels = 2) {
    if (engine.frameSize !== DENOISE_FRAME_SIZE) throw new Error("Unsupported RNNoise frame size");
    this.channels = [];
    this.position = 0;
    try {
      for (let channel = 0; channel < maxChannels; channel++) {
        this.channels.push({
          state: engine.createDenoiseState(),
          input: new Float32Array(DENOISE_FRAME_SIZE),
          output: new Float32Array(DENOISE_FRAME_SIZE),
          probability: 0,
        });
      }
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  process(input, output, speech) {
    const frames = output[0].length;
    const channels = Math.min(input.length, this.channels.length);
    for (let sample = 0; sample < frames; sample++) {
      const position = this.position;
      let probability = 0;
      for (let channel = 0; channel < this.channels.length; channel++) {
        const entry = this.channels[channel];
        // Process only captured channels; mirror mono output instead of doing
        // inference twice. Feed zeros when disconnected to drain buffered audio.
        if (channel < channels || (channel === 0 && channels === 0)) {
          entry.input[position] = (input[channel]?.[sample] ?? 0) * 32768;
          probability = Math.max(probability, entry.probability);
        }
      }
      for (let channel = 0; channel < output.length; channel++) {
        output[channel][sample] = this.channels[channel < channels ? channel : 0].output[position];
      }
      speech[0][sample] = probability;
      this.position++;
      if (this.position === DENOISE_FRAME_SIZE) {
        this.position = 0;
        for (let channel = 0; channel < Math.max(1, channels); channel++) {
          const entry = this.channels[channel];
          const vad = entry.state.processFrame(entry.input);
          if (!Number.isFinite(vad)) throw new Error("RNNoise returned invalid speech probability");
          entry.probability = Math.max(0, Math.min(1, vad));
          for (let i = 0; i < DENOISE_FRAME_SIZE; i++) {
            const value = entry.input[i] / 32768;
            if (!Number.isFinite(value)) throw new Error("RNNoise returned invalid audio");
            entry.output[i] = value;
          }
        }
      }
    }
  }

  destroy() {
    for (const channel of this.channels) channel.state.destroy();
    this.channels.length = 0;
  }
}
