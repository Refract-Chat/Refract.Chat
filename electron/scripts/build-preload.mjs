import { mkdir, readFile, writeFile } from "node:fs/promises";
import { APP_AUDIO_PORT_MESSAGE, DATE_FORMAT_ARG, DESKTOP_IPC } from "../dist/shared/desktopProtocol.js";

// A sandboxed preload can require Electron, but cannot import local modules.
// Inline only protocol data at build time; the resulting preload stays standalone.
const template = await readFile(new URL("../src/preload/preload.js", import.meta.url), "utf8");
const marker = "__DESKTOP_PROTOCOL__";
if (template.split(marker).length !== 2) throw new Error("Expected one desktop protocol placeholder in preload.js");
const protocol = JSON.stringify({ APP_AUDIO_PORT_MESSAGE, DATE_FORMAT_ARG, DESKTOP_IPC });
const outDir = new URL("../dist/preload/", import.meta.url);
await mkdir(outDir, { recursive: true });
await writeFile(
  new URL("preload.cjs", outDir),
  template.replace(marker, () => protocol),
);
