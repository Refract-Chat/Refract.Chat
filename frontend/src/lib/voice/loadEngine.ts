/**
 * The voice engine (lib/voice/engine.ts), loaded once, on demand: joining a
 * call, sharing a screen or checking which codecs this browser can encode
 * waits for it; everything else in the app never does. `prefetchVoiceEngine`
 * starts the download early, when the app is idle or a voice channel is
 * pointed at, so joining rarely waits on the network.
 */
type VoiceEngine = typeof import("./engine");

let pending: Promise<VoiceEngine> | null = null;
let loaded: VoiceEngine | null = null;

export function loadVoiceEngine(): Promise<VoiceEngine> {
  pending ??= import("./engine").then(
    (engine) => (loaded = engine),
    (error) => {
      // a failed download (offline, or a deploy replaced the chunk) is tried again next time
      pending = null;
      throw error;
    },
  );
  return pending;
}

/** start loading it without waiting; a failure here is retried by whoever needs it */
export function prefetchVoiceEngine(): void {
  loadVoiceEngine().catch(() => {});
}

/**
 * The engine, for code that only runs once a call is up: a room only exists
 * after joining loaded it.
 */
export function voiceEngine(): VoiceEngine {
  if (!loaded) throw new Error("the voice engine is used before a call loaded it");
  return loaded;
}
