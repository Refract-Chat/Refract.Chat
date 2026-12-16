/**
 * The process that captures one app's sound, forked by AppAudioHost
 * (appAudio.ts) for one listing or one share and ended when that is done. It is the only place the
 * native capture module (process-audio-capture, built into native/win32-x64 by
 * scripts/build-app-audio.mjs) is loaded, so a fault in it, or a start that
 * stalls, ends this process and not the app.
 *
 * Asked to list, it answers with running apps, including silent windows and
 * background audio apps. Asked to start, it captures that app and posts its
 * sound on the port it was given, in blocks of
 * interleaved samples: { channels, sampleRate, samples: Float32Array }.
 */
import { createRequire } from "module";
import { listedApps, type CapturedProcess, type WorkerRequest } from "../main/appAudio.js";

interface CapturedSound {
  buffer: Float32Array;
  channels: number;
  sampleRate: number;
}

interface CaptureModule {
  getProcessList(): CapturedProcess[];
  startCapture(pid: number, onSound: (sound: CapturedSound) => void): boolean;
}

let capture: CaptureModule | null = null;

function load(addon: string): CaptureModule {
  if (!capture) {
    const native = createRequire(import.meta.url)(addon) as { AudioCaptureAddon: new () => CaptureModule };
    capture = new native.AudioCaptureAddon();
  }
  return capture;
}

const parentPort = process.parentPort;

parentPort.on("message", (event) => {
  const request = event.data as WorkerRequest | null;
  try {
    if (request?.type === "list") {
      parentPort.postMessage({ type: "apps", apps: listedApps(load(request.addon).getProcessList()) });
    } else if (request?.type === "start") {
      // Windows captures one process; the whole system's sound is Chromium's loopback
      if (!("pid" in request)) throw new Error("only one app's sound can be captured here");
      const [port] = event.ports;
      if (!port) throw new Error("no port to send the sound on");
      const started = load(request.addon).startCapture(request.pid, ({ buffer, channels, sampleRate }) =>
        port.postMessage({ channels, sampleRate, samples: buffer }),
      );
      parentPort.postMessage({ type: "started", ok: started });
    }
  } catch (error) {
    parentPort.postMessage({ type: "failed", error: error instanceof Error ? error.message : String(error) });
  }
});
