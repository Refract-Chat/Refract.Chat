import { defineConfig, mergeConfig } from "vite";
import applicationConfig from "./vite.config.js";

// Frontend for the second local development backend (website/src/docs/develop/second-instance.md).
// localhost:3002 is that instance's federation identity, so the port must not drift.
const secondBackend = "http://localhost:8878";

export default defineConfig((environment) =>
  mergeConfig(applicationConfig(environment), {
    // Both dev servers force a dependency re-optimise on startup; sharing a cache
    // would delete the other running server's pre-bundled deps out from under it.
    cacheDir: "node_modules/.vite-second",
    server: {
      port: 3002,
      strictPort: true,
      proxy: {
        "/api": { target: secondBackend },
        "/.well-known": { target: secondBackend },
        "/federation": { target: secondBackend },
      },
    },
  }),
);
