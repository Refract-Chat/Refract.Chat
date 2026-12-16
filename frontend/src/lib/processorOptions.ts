/**
 * LiveKit starts a track processor with the call's AudioContext, but restarts
 * it - when the microphone is captured again for a new device or new noise
 * suppression setting - with only the new track. The chain carries on in the
 * context it started in; without one it has nowhere to run.
 *
 * Checked before anything is torn down, so a restart that cannot work leaves
 * the running chain alone rather than silencing the microphone.
 */
export function withAudioContext<T extends { audioContext?: BaseAudioContext }, C extends BaseAudioContext>(
  options: T,
  fallback: C | undefined,
): T & { audioContext: C | NonNullable<T["audioContext"]> } {
  const audioContext = options.audioContext ?? fallback;
  if (!audioContext) throw new Error("the microphone chain has no audio context to run in");
  return { ...options, audioContext } as T & { audioContext: C | NonNullable<T["audioContext"]> };
}
