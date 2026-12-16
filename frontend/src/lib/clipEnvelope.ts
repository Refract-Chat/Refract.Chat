// Uploaded clips can begin or end at a nonzero sample. A short envelope keeps
// those discontinuities, and stopping a clip mid-wave, from becoming a click.
const FADE_SECONDS = 0.005;

export function scheduleClipEnvelope(gain: AudioParam, level: number, start: number, duration: number): void {
  const fade = Math.min(FADE_SECONDS, duration / 2);
  gain.setValueAtTime(0, start);
  gain.linearRampToValueAtTime(level, start + fade);
  gain.setValueAtTime(level, start + duration - fade);
  gain.linearRampToValueAtTime(0, start + duration);
}

/** Return when it is safe to stop and disconnect the source. */
export function fadeOutClip(gain: AudioParam, now: number): number {
  if (typeof gain.cancelAndHoldAtTime === "function") gain.cancelAndHoldAtTime(now);
  else {
    const level = gain.value;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(level, now);
  }
  const end = now + FADE_SECONDS;
  gain.linearRampToValueAtTime(0, end);
  return end;
}
