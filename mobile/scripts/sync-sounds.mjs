import { copyFile, mkdir, readdir } from "node:fs/promises";

// Keep copies inside mobile/: the EAS archive intentionally excludes frontend/.
// Android raw resources require underscores instead of the frontend's hyphens.
const source = new URL("../../frontend/public/audio/", import.meta.url);
const destination = new URL("../assets/audio/", import.meta.url);
await mkdir(destination, { recursive: true });
for (const filename of (await readdir(source)).sort()) {
  if (!filename.endsWith(".wav")) continue;
  await copyFile(new URL(filename, source), new URL(filename.replaceAll("-", "_"), destination));
}
