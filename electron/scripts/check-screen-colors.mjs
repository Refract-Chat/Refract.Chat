/** Interactive Windows hardware check. No account, server, recording or HDR setting changes. */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") throw new Error("Run this hardware check on Windows with an HDR display.");
const legacy = process.argv.includes("--legacy");
const root = await mkdtemp(path.join(os.tmpdir(), "refract-screen-colors-"));
try {
  console.log("Displaying a temporary color chart; sampling only its patches through screen capture and local WebRTC.");
  console.log(
    `Capture: ${legacy ? "legacy DXGI comparison" : "Refract WGC configuration"}. Leave the chart unobscured.`,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(
    createRequire(import.meta.url)("electron"),
    [fileURLToPath(new URL("./screen-colors-fixture.cjs", import.meta.url)), root, ...(legacy ? ["--legacy"] : [])],
    { env, windowsHide: true, stdio: "ignore" },
  );
  const timeout = setTimeout(() => child.kill(), 45000);
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  }).finally(() => clearTimeout(timeout));
  const result = JSON.parse(await readFile(path.join(root, "result.json"), "utf8"));
  console.log(JSON.stringify({ ...result, captures: undefined }, null, 2));
  for (const capture of result.captures) {
    console.log(
      `Attempt ${capture.attempt}: capture error ${capture.captureMaxError}/255; decoded WebRTC error ${capture.receivedMaxError}/255.`,
    );
    if (code !== 0) console.log(JSON.stringify(capture));
  }
  process.exitCode = code === 0 ? 0 : 1;
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
