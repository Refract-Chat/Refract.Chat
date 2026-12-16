/* global AudioWorkletProcessor, registerProcessor, sampleRate */

// Speech-dependent air and uneven quaver. The oscillators control the existing
// speech; they never enter the audio output as a carrier or a constant drone.
const PARAMETERS = ["air", "tremble", "jitter"];
class VoiceCharacterTexture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffers = [
      new Float32Array(Math.ceil(sampleRate * 0.02) + 2),
      new Float32Array(Math.ceil(sampleRate * 0.02) + 2),
    ];
    this.position = 0;
    this.phase = 0;
    this.secondPhase = 1.3;
    this.slowPhase = 0;
    this.seed = 0x1234abcd;
    this.noiseLow = 0;
    this.noiseBase = 0;
    this.envelopes = new Float32Array(2);
    this.decay = Math.exp(-1 / (sampleRate * 0.012));
    this.lowCoefficient = 1 - Math.exp((-2 * Math.PI * 4500) / sampleRate);
    this.baseCoefficient = 1 - Math.exp((-2 * Math.PI * 1200) / sampleRate);
    this.smooth = 1 - Math.exp(-1 / (sampleRate * 0.025));
    this.values = { air: 0, tremble: 0, jitter: 0 };
    this.target = { ...this.values };
    this.initial = true;
    this.alive = true;
    this.port.onmessage = ({ data }) => {
      if (data?.type === "destroy") this.alive = false;
      else if (data?.type === "config") {
        for (const [name, maximum] of [
          ["air", 0.15],
          ["tremble", 0.2],
          ["jitter", 0.00035],
        ]) {
          const value = Number(data[name]);
          this.target[name] = Number.isFinite(value) ? Math.max(0, Math.min(maximum, value)) : 0;
          if (this.initial) this.values[name] = this.target[name];
        }
        this.initial = false;
      }
    };
  }

  process(inputs, outputs) {
    if (!this.alive) return false;
    const input = inputs[0];
    const output = outputs[0];
    const size = this.buffers[0].length;
    for (let i = 0; i < output[0].length; i++) {
      for (const name of PARAMETERS) this.values[name] += (this.target[name] - this.values[name]) * this.smooth;
      const first = Math.sin(this.phase),
        second = Math.sin(this.secondPhase);
      // Different rates plus slowly varying speed avoid a fixed chorus wobble.
      const quaver = first * 0.7 + second * 0.3;
      const delay = (0.006 + this.values.jitter * quaver) * sampleRate;
      const read = (this.position - delay + size) % size;
      const low = Math.floor(read),
        fraction = read - low;
      const amplitude = 1 - this.values.tremble * (0.4 + first * 0.35 + second * 0.25);
      this.phase += (2 * Math.PI * (4.7 + Math.sin(this.slowPhase) * 0.45)) / sampleRate;
      this.secondPhase += (2 * Math.PI * 6.31) / sampleRate;
      this.slowPhase += (2 * Math.PI * 0.37) / sampleRate;
      if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
      if (this.secondPhase > 2 * Math.PI) this.secondPhase -= 2 * Math.PI;
      if (this.slowPhase > 2 * Math.PI) this.slowPhase -= 2 * Math.PI;

      this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
      const noise = this.seed / 0xffffffff - 0.5;
      this.noiseLow += (noise - this.noiseLow) * this.lowCoefficient;
      this.noiseBase += (this.noiseLow - this.noiseBase) * this.baseCoefficient;
      const breath = (this.noiseLow - this.noiseBase) * 2;
      for (let c = 0; c < output.length; c++) {
        const value = input[c]?.[i] ?? input[0]?.[i] ?? 0;
        this.buffers[c][this.position] = Number.isFinite(value) ? value : 0;
        const buffer = this.buffers[c];
        const peak = Math.max(Math.abs(buffer[low]), Math.abs(buffer[(low + 1) % size]));
        this.envelopes[c] = Math.max(peak, this.envelopes[c] * this.decay);
      }
      for (let c = 0; c < output.length; c++) {
        const buffer = this.buffers[c];
        const sample = buffer[low] * (1 - fraction) + buffer[(low + 1) % size] * fraction;
        // Air follows speech and ends with it; a pause must not acquire a hiss.
        const air = Math.abs(sample) > this.envelopes[c] * 1e-5 ? this.values.air * this.envelopes[c] * breath : 0;
        output[c][i] = sample * amplitude + air;
      }
      this.position = (this.position + 1) % size;
    }
    return true;
  }
}
registerProcessor("refract-voice-character-texture", VoiceCharacterTexture);
