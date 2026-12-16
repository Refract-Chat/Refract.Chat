/// <reference types="node" />

import { defineConfig, devices } from "@playwright/test";
import { browserTimeouts, browserOperationTimeouts } from "./playwright.timeouts";

// the parent harness owns both backends, frontend proxies and their isolated data.
export default defineConfig({
  ...browserTimeouts,
  testDir: "./tests/federation",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  workers: 1,
  retries: 0,
  // Federation assertions include cross-instance delivery and outbox processing.
  expect: { timeout: 25_000 },
  outputDir: "test-results/federation",
  reporter: [
    ["list"],
    ["junit", { outputFile: "test-results/federation.xml" }],
    ["html", { open: "never", outputFolder: "playwright-report/federation" }],
  ],
  use: {
    ...browserOperationTimeouts,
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
  ],
});
