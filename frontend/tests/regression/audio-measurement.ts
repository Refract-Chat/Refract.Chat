/** Silence is zero energy; malformed DSP output must never be reported as silence. */
export function rmsDecibels(sum: number, samples: number): number {
  if (!Number.isSafeInteger(samples) || samples <= 0 || !Number.isFinite(sum) || sum < 0) {
    throw new Error(`Invalid audio measurement: energy=${sum}, samples=${samples}`);
  }
  return sum === 0 ? -200 : 10 * Math.log10(sum / samples);
}
