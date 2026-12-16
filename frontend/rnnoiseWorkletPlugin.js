/**
 * Shiguredo 2025.1.5 embeds a browser-only Emscripten loader. AudioWorklet has
 * WebAssembly but no window/WorkerGlobalScope. A module-local alias satisfies
 * that loader's environment check without adding globals to the audio thread.
 * Keep this scoped to the pinned engine; no DOM APIs are used by its loader.
 */
export function rnnoiseWorkletPlugin() {
  return {
    name: "rnnoise-audio-worklet",
    enforce: "pre",
    transform(code, id) {
      if (!id.split("?")[0].replaceAll("\\", "/").endsWith("/@shiguredo/rnnoise-wasm/dist/rnnoise.js")) return;
      return { code: `const window = globalThis;\n${code}`, map: null };
    },
  };
}
