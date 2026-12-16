// Vite bundles the engine into a same-origin module, including its embedded WASM.
// addModule uses this URL as an AudioWorklet module; no Worker is constructed.
import denoiserWorkletUrl from "./voiceDenoiser.worklet.js?worker&url";

const modules = new WeakMap<AudioContext, Promise<void>>();
const START_TIMEOUT_MS = 8000;

export interface VoiceDenoiser {
  node: AudioWorkletNode;
  latencyMs: number;
  destroy(): void;
}

export async function createVoiceDenoiser(
  context: AudioContext,
  onFailure: (error: unknown) => void,
  isCurrent: () => boolean,
): Promise<VoiceDenoiser> {
  let node: AudioWorkletNode | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let initialized = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(timer);
    if (node) {
      node.onprocessorerror = null;
      node.port.onmessage = null;
      node.port.postMessage({ type: "destroy" });
      node.port.close();
      node.disconnect();
    }
  };
  try {
    const ready = new Promise<number>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Noise suppression initialization timed out")), START_TIMEOUT_MS);
      const fail = (error: unknown) => {
        if (initialized && !destroyed) onFailure(error);
        else reject(error);
      };
      let loading = modules.get(context);
      if (!loading) {
        loading = context.audioWorklet.addModule(denoiserWorkletUrl);
        modules.set(context, loading);
        loading.catch(() => modules.delete(context));
      }
      void loading
        .then(() => {
          if (destroyed || !isCurrent()) throw new Error("Noise suppression loading superseded");
          node = new AudioWorkletNode(context, "refract-voice-denoiser", {
            numberOfInputs: 1,
            numberOfOutputs: 2,
            outputChannelCount: [2, 1],
            channelCount: 2,
            channelCountMode: "max",
          });
          node.onprocessorerror = () => fail(new Error("Noise suppression stopped processing"));
          node.port.onmessage = ({ data }) => {
            if (data?.type === "error") fail(new Error(data.message));
            else if (data?.type === "ready" && Number.isFinite(data.latencyMs) && data.latencyMs >= 0) {
              resolve(data.latencyMs);
            }
          };
        })
        .catch(fail);
    });
    const latencyMs = await ready;
    clearTimeout(timer);
    if (!node || !isCurrent()) throw new Error("Noise suppression loading superseded");
    initialized = true;
    return { node, latencyMs, destroy };
  } catch (error) {
    destroy();
    throw error;
  }
}
