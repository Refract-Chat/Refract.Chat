import { defineConfig } from "@playwright/test";
import { availableParallelism } from "node:os";
import { browserTimeouts, browserOperationTimeouts, builtServerStartupTimeout } from "./playwright.timeouts";

const reportName = process.env.CI_NODE_INDEX ? `regression-${process.env.CI_NODE_INDEX}` : "regression";

export default defineConfig({
  ...browserTimeouts,
  testDir: "./tests/regression",
  outputDir: "test-results/regression",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // A CLI retry override must never turn an unstable regression into green CI.
  failOnFlakyTests: true,
  retries: 0,
  // Each test owns a fresh browser context. Two, as each CI job runs, so a local
  // run leaves the machine usable; --workers overrides it.
  workers: Math.min(2, Math.max(1, Math.floor(availableParallelism() / 2))),
  reporter: [
    ["list"],
    ["junit", { outputFile: `test-results/${reportName}.xml` }],
    ["json", { outputFile: `test-results/${reportName}.json` }],
  ],
  use: {
    ...browserOperationTimeouts,
    baseURL: "http://127.0.0.1:3107",
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    // DOM snapshots without screencast frames: a failing test still gets its trace and
    // screenshot, while the passing majority stop paying to record a film of themselves
    trace: { mode: "retain-on-failure", screenshots: false },
    screenshot: "only-on-failure",
  },
  webServer: {
    // built once per run, then served as static files
    command:
      "yarn vite build --config vite.regression.config.ts && yarn vite preview --config vite.regression.config.ts",
    url: "http://127.0.0.1:3107/tests/regression/index.html",
    reuseExistingServer: false,
    timeout: builtServerStartupTimeout,
  },
});
