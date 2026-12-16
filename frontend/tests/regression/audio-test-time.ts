export const AUDIO_PROGRESS_TIMEOUT_MS = 30_000;

/** Wait for the audio graph to process a duration, even if CI throttles its thread. */
export async function waitForAudioTime(context: BaseAudioContext, milliseconds: number): Promise<void> {
  const start = context.currentTime;
  const deadline = performance.now() + AUDIO_PROGRESS_TIMEOUT_MS;
  while ((context.currentTime - start) * 1000 < milliseconds) {
    if (context.state === "closed" || performance.now() >= deadline) {
      throw new Error(
        `Audio graph is ${context.state}; rendered ${Math.round((context.currentTime - start) * 1000)} of ${milliseconds} ms`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
