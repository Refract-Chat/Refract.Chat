/**
 * The process that shares sound on Linux, forked by AppAudioHost (appAudio.ts)
 * for one listing or one share and ended when that is done. It is the only
 * place the native module (venmic, fetched into native/linux-x64 by
 * scripts/build-linux-audio.mjs) is loaded, so a fault in it ends this process
 * and not the app.
 *
 * Asked to list, it answers with the apps playing sound through PipeWire, and
 * whether PipeWire is there at all. Asked to start, it links one app's streams,
 * or every app's but this app's own, into a virtual microphone,
 * "vencord-screen-share", which the page then opens. The links and the
 * microphone last as long as this process: ending it ends the share's sound.
 */
import { createRequire } from "module";
import { pipewireApps, type PipeWireNode, type WorkerRequest } from "../main/appAudio.js";

type NodeMatch = Record<string, string>;

interface PatchBay {
  list(props?: string[]): PipeWireNode[];
  link(data: {
    include: NodeMatch[];
    exclude: NodeMatch[];
    only_speakers?: boolean;
    only_default_speakers?: boolean;
    ignore_devices?: boolean;
    mute?: boolean;
  }): boolean;
  unlink(): void;
}

interface PatchBayModule {
  PatchBay: { new (): PatchBay; hasPipeWire(): boolean };
}

let native: PatchBayModule | null = null;
let patchBay: PatchBay | null = null;

function load(addon: string): PatchBayModule {
  native ??= createRequire(import.meta.url)(addon) as PatchBayModule;
  return native;
}

const byProcess = (pid: number): NodeMatch => ({ "application.process.id": String(pid) });

const parentPort = process.parentPort;

parentPort.on("message", (event) => {
  const request = event.data as WorkerRequest | null;
  try {
    if (request?.type === "list") {
      const module = load(request.addon);
      const pipewire = module.PatchBay.hasPipeWire();
      const nodes = pipewire ? new module.PatchBay().list() : [];
      parentPort.postMessage({ type: "apps", apps: pipewireApps(nodes), system: pipewire });
    } else if (request?.type === "start") {
      const module = load(request.addon);
      if (!module.PatchBay.hasPipeWire()) throw new Error("PipeWire is not running");
      patchBay ??= new module.PatchBay();
      const ok = patchBay.link({
        // with no app named, every stream is linked but the excluded ones
        include: "pid" in request ? [byProcess(request.pid)] : [],
        exclude: "exclude" in request ? request.exclude.map(byProcess) : [],
        // only what plays to speakers, never a microphone or other device: a picked app on
        // whichever it uses, the whole system on the ones the person is hearing
        only_speakers: true,
        only_default_speakers: !("pid" in request),
        ignore_devices: true,
        mute: false,
      });
      parentPort.postMessage({ type: "started", ok });
    }
  } catch (error) {
    parentPort.postMessage({ type: "failed", error: error instanceof Error ? error.message : String(error) });
  }
});
