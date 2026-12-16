/// <reference types="node" />

import { defineConfig, devices } from "@playwright/test";
import {
  browserTimeouts,
  browserOperationTimeouts,
  browserStartupTimeout,
  builtServerStartupTimeout,
} from "./playwright.timeouts";

// E2E always starts its own application. Never reuse the developer's preview,
// API, database, provider credentials, or media directory.
export default defineConfig({
  ...browserTimeouts,
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 2,
  outputDir: "test-results/e2e",
  reporter: [["list"], ["junit", { outputFile: "test-results/e2e.xml" }], ["html", { open: "never" }]],

  use: {
    ...browserOperationTimeouts,
    baseURL: "http://127.0.0.1:13101",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },

  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
        launchOptions: { executablePath: process.env.E2E_CHROMIUM_EXECUTABLE || undefined },
      },
    },
    {
      name: "firefox",
      use: {
        ...devices["Desktop Firefox"],
        launchOptions: { executablePath: process.env.E2E_FIREFOX_EXECUTABLE || undefined },
      },
    },
  ],

  // The Node setup runs real migrations in a new directory on every invocation.
  webServer: [
    // start the backend server
    {
      command: "node ../backend/scripts/e2e-setup.mjs",
      stdout: "pipe",
      url: "http://127.0.0.1:18778/health",
      reuseExistingServer: false,
      timeout: browserStartupTimeout,
    },

    // serve the built frontend; ready.sh builds it once for every suite (REFRACT_PREBUILT)
    {
      command: `${process.env.REFRACT_PREBUILT ? "" : "yarn build && "}yarn vite preview --config vite.e2e.config.ts`,
      url: "http://127.0.0.1:13101",
      reuseExistingServer: false,
      timeout: builtServerStartupTimeout,
    },
  ],
});
