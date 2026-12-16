/* global AudioWorkletProcessor, registerProcessor, currentFrame */
class VoiceQualityRecorder extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.start = processorOptions.start;
    this.length = processorOptions.length;
    this.samples = new Float32Array(this.length);
    this.alive = true;
  }
  process(inputs, outputs) {
    for (const channel of outputs[0]) channel.fill(0);
    const input = inputs[0]?.[0];
    if (!this.alive) return false;
    if (input) {
      for (let i = 0; i < input.length; i++) {
        const position = currentFrame + i - this.start;
        if (position >= 0 && position < this.length) this.samples[position] = input[i];
      }
    }
    if (currentFrame + outputs[0][0].length >= this.start + this.length) {
      this.port.postMessage(this.samples, [this.samples.buffer]);
      this.alive = false;
    }
    return this.alive;
  }
}
registerProcessor("voice-quality-recorder", VoiceQualityRecorder);
