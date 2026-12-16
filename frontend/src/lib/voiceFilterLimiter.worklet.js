/* global AudioWorkletProcessor, registerProcessor, sampleRate */

/** Stereo-linked peak protection. Look ahead two milliseconds rather than
 * distorting every sample, as a waveshaper applied to all presets would do. */
class VoiceFilterLimiter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.delay = Math.ceil(sampleRate * 0.002);
    this.buffers = [new Float32Array(this.delay), new Float32Array(this.delay)];
    this.position = 0;
    this.gain = 1;
    // A monotonic queue keeps the largest peak across the whole lookahead.
    // Repeated loud syllables must not let the gain recover before they leave.
    this.peaks = new Float64Array(this.delay + 1);
    this.frames = new Float64Array(this.delay + 1);
    this.head = 0;
    this.count = 0;
    this.frame = 0;
    this.release = 1 - Math.exp(-1 / (sampleRate * 0.06));
    this.alive = true;
    this.port.onmessage = ({ data }) => {
      if (data?.type === "destroy") this.alive = false;
    };
  }
  process(inputs, outputs) {
    if (!this.alive) return false;
    const input = inputs[0];
    const output = outputs[0];
    for (let i = 0; i < output[0].length; i++) {
      let peak = 0;
      for (let c = 0; c < output.length; c++) {
        const sample = input[c]?.[i] ?? input[0]?.[i] ?? 0;
        peak = Math.max(peak, Number.isFinite(sample) ? Math.abs(sample) : 0);
      }
      const size = this.peaks.length;
      while (this.count && this.frames[this.head] < this.frame - this.delay) {
        this.head = (this.head + 1) % size;
        this.count--;
      }
      while (this.count && this.peaks[(this.head + this.count - 1) % size] <= peak) this.count--;
      const tail = (this.head + this.count) % size;
      this.peaks[tail] = peak;
      this.frames[tail] = this.frame++;
      this.count++;
      const maximum = this.peaks[this.head];
      const target = maximum > 0.89 ? 0.89 / maximum : 1;
      if (target < this.gain) this.gain = target;
      else this.gain += (target - this.gain) * this.release;
      for (let c = 0; c < output.length; c++) {
        const ring = this.buffers[c];
        const delayed = ring[this.position];
        const sample = input[c]?.[i] ?? input[0]?.[i] ?? 0;
        ring[this.position] = Number.isFinite(sample) ? sample : 0;
        // Cover floating-point roundoff at the ceiling.
        output[c][i] = Math.max(-0.89, Math.min(0.89, delayed * this.gain));
      }
      this.position = (this.position + 1) % this.delay;
    }
    return true;
  }
}
registerProcessor("refract-voice-filter-limiter", VoiceFilterLimiter);
