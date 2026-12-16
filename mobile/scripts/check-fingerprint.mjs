import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const [platform, profileName] = process.argv.slice(2);

try {
  if (!["ios", "android"].includes(platform) || !profileName) {
    throw new Error("Usage: node scripts/check-fingerprint.mjs <ios|android> <build-profile>");
  }
  // Native CommonJS must parse without Expo's Babel fallback on every platform.
  // In particular, require() + export default loads compiler modules on Windows.
  try {
    new Script(readFileSync(new URL("../app.config.js", import.meta.url), "utf8"), { filename: "app.config.js" });
  } catch {
    throw new Error(
      "Keep app.config.js in CommonJS syntax (module.exports, not import/export) to avoid platform-dependent fingerprints.",
    );
  }
  const eas = JSON.parse(readFileSync(new URL("../eas.json", import.meta.url), "utf8"));
  function profileEnv(name, visited = new Set()) {
    if (visited.has(name)) throw new Error(`Circular build profile inheritance: ${name}`);
    const profile = eas.build[name];
    if (!profile) throw new Error(`Unknown build profile: ${name}`);
    visited.add(name);
    return {
      ...(profile.extends ? profileEnv(profile.extends, visited) : {}),
      ...profile.env,
      ...profile[platform]?.env,
    };
  }
  // Repair existing installs as well as fresh ones. Prebuild must not change
  // a dependency's native source after this local fingerprint is calculated.
  require("./patch-expo-video.cjs").patchExpoVideo(projectRoot);
  const result = spawnSync(
    process.execPath,
    [require.resolve("expo-updates/bin/cli.js"), "runtimeversion:resolve", "--platform", platform],
    {
      cwd: projectRoot,
      env: { ...process.env, ...profileEnv(profileName) },
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || "Expo could not calculate the runtime fingerprint.");
  }
  const fingerprint = JSON.parse(result.stdout);
  const sources = fingerprint.fingerprintSources ?? [];
  for (const reason of ["expoConfig", "expoConfigPlugins", "expoConfigExternalFile"]) {
    if (!sources.some((source) => source.hash && source.reasons?.includes(reason))) {
      throw new Error(
        `Incomplete fingerprint: ${reason} is missing. Build stopped before upload. Check the Windows Node PATH correction in app.config.js and Expo config/plugin errors.`,
      );
    }
  }
  if (!fingerprint.runtimeVersion) throw new Error("Expo returned no runtime version.");
  console.log(`Fingerprint check passed (${platform}/${profileName}): ${fingerprint.runtimeVersion}`);
  console.log("Local Expo config, plugins and assets are included. EAS will verify its build environment separately.");
} catch (error) {
  console.error(`Fingerprint check failed: ${error.message}`);
  process.exitCode = 1;
}
