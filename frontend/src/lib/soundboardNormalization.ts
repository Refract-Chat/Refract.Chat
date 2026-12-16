const RMS_CEILING = 10 ** (-20 / 20);
const PEAK_CEILING = 10 ** (-3 / 20);
const WINDOW_SECONDS = 0.05;

/**
 * Attenuate loud clips before applying their saved volume. This conservative
 * soundboard policy measures the loudest channel's strongest 50 ms window,
 * rather than allowing silence to dilute its level; it is not LUFS metering.
 * One gain preserves dynamics and channel balance, and never boosts quiet audio.
 * The caller caches the returned buffer so analysis runs only once per decode.
 */
export function normalizeSoundboardBuffer<
  T extends Pick<AudioBuffer, "length" | "sampleRate" | "numberOfChannels" | "getChannelData">,
>(buffer: T): T {
  if (!buffer.length) return buffer;
  const window = Math.min(buffer.length, Math.max(1, Math.round(buffer.sampleRate * WINDOW_SECONDS)));
  let peak = 0;
  let strongestEnergy = 0;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    let energy = 0;
    for (let i = 0; i < samples.length; i++) {
      const sample = Number.isFinite(samples[i]) ? samples[i] : 0;
      samples[i] = sample;
      peak = Math.max(peak, Math.abs(sample));
      energy += sample * sample;
      if (i >= window) energy -= samples[i - window] ** 2;
      if (i >= window - 1) strongestEnergy = Math.max(strongestEnergy, energy);
    }
  }

  const rms = Math.sqrt(strongestEnergy / window);
  const gain = Math.min(1, RMS_CEILING / rms, PEAK_CEILING / peak);
  if (gain < 1) {
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) samples[i] *= gain;
    }
  }
  return buffer;
}
