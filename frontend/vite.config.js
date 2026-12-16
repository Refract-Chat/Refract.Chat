import { defineConfig } from "vite";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";

import tsconfigPaths from "vite-tsconfig-paths";

import { execFileSync } from "node:child_process";
import path from "path";
import { rnnoiseWorkletPlugin } from "./rnnoiseWorkletPlugin.js";
import { pdfjsAssetsPlugin } from "./pdfjsAssetsPlugin.js";
import { thirdPartyNoticesPlugin } from "./thirdPartyNoticesPlugin.js";

const backendTarget = process.env.REFRACT_PROXY_TARGET || "http://localhost:8778";

function git(...args) {
  try {
    const output = execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return output.trim() || null;
  } catch {
    // no git, or not a checkout (the Docker build)
    return null;
  }
}

/**
 * What this build is, for the settings sidebar: the release tag it was built
 * from (else 1.0.0), and its branch and short commit. CI passes them in, into
 * the Docker build too (.github/workflows/ci.yml, Dockerfile); other builds read git.
 */
function readBuildInfo() {
  const tag = process.env.REFRACT_VERSION;
  const branch = process.env.REFRACT_GIT_BRANCH || git("rev-parse", "--abbrev-ref", "HEAD");
  return {
    // tags are both v1.3.0 and 1.3.0; the releases are named 1.3.0
    version: tag ? tag.replace(/^v/, "") : "1.0.0",
    // a detached checkout has no branch
    branch: branch === "HEAD" ? null : branch,
    // eight characters, as release builds show them (scripts/release.sh)
    commit: process.env.REFRACT_GIT_COMMIT || git("rev-parse", "--short=8", "HEAD"),
  };
}

const buildInfo = readBuildInfo();

export default defineConfig((configEnv) => {
  return {
    // base: "./",
    plugins: [
      thirdPartyNoticesPlugin(),
      rnnoiseWorkletPlugin(),
      pdfjsAssetsPlugin(),
      react(),
      tsconfigPaths(),
      tailwindcss(),
    ],
    worker: { format: "es", plugins: () => [rnnoiseWorkletPlugin()] },
    define: {
      "import.meta.env.BUILD_VERSION": JSON.stringify(buildInfo.version),
      "import.meta.env.BUILD_GIT_BRANCH": JSON.stringify(buildInfo.branch),
      "import.meta.env.BUILD_GIT_COMMIT": JSON.stringify(buildInfo.commit),
    },
    cacheDir: process.env.REFRACT_VITE_CACHE_DIR || "node_modules/.vite",
    // The local SDK is copied into node_modules without changing the lockfile.
    // Rebuild dependencies on startup so new SDK exports cannot use an old bundle.
    // nspell is only imported from a worker, which the startup scan doesn't follow.
    optimizeDeps: { force: true, include: ["nspell"], exclude: ["@shiguredo/rnnoise-wasm"] },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "src"),
      },
    },
    server: {
      port: 3001,
      host: "0.0.0.0",
      historyApiFallback: true,
      sourcemap: true,
      proxy: {
        // proxy /api requests to backend; REFRACT_PROXY_TARGET points a second dev
        // server at a second backend, for trying federation between two instances
        "/api": {
          target: backendTarget,
          changeOrigin: true,
          secure: false,
          ws: true,
        },
        // other instances find this one here, and talk to it through the federation API
        "/.well-known": { target: backendTarget, changeOrigin: true, secure: false },
        "/federation": { target: backendTarget, changeOrigin: true, secure: false },
        // the activities packaged with Refract, which the backend serves
        "/activities": { target: backendTarget, changeOrigin: true, secure: false },
      },
    },
    build: {
      outDir: "dist",
      sourcemap: configEnv.mode !== "production",
    },

    // File types to support raw imports. Never add .css, .tsx, or .ts files to this.
    assetsInclude: ["**/*.svg", "**/*.csv"],
  };
});
