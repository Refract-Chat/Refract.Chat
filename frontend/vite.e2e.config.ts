import { defineConfig, mergeConfig } from "vite";
import applicationConfig from "./vite.config.js";

export default defineConfig((environment) =>
  mergeConfig(applicationConfig(environment), {
    // Keep the running preview's optimized dependencies and .env separate.
    cacheDir: "node_modules/.vite-e2e",
    envDir: "tests/e2e/environment",
    server: {
      host: "127.0.0.1",
      port: 13101,
      strictPort: true,
      proxy: { "/api": { target: "http://127.0.0.1:18778" } },
    },
    // The suite serves the production build (`yarn build`, in dist/), not the dev
    // server: a page is a few cached files rather than hundreds of modules
    // compiled on request. Preview takes its proxy from `server` above.
    preview: { host: "127.0.0.1", port: 13101, strictPort: true },
  }),
);
