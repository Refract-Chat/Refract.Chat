/**
 * Shared runners compile fixtures and run real browsers/audio under contention.
 * These are ceilings, not sleeps: successful operations still finish immediately.
 * Bound each operation and test; the CI job owns the overall suite deadline so
 * adding tests cannot silently consume the remaining budget of later tests.
 */
export const browserTimeouts = {
  timeout: 120_000,
  expect: { timeout: 20_000 },
  globalTimeout: 0,
} as const;

export const browserOperationTimeouts = {
  actionTimeout: 30_000,
  navigationTimeout: 60_000,
} as const;

export const browserStartupTimeout = 180_000;

/** A web server that builds the frontend before serving it: the build's time on a shared runner, then startup. */
export const builtServerStartupTimeout = browserStartupTimeout + 5 * 60_000;
