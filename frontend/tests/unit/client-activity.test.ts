import assert from "node:assert/strict";
import { test } from "node:test";
import { createClientActivityReporter } from "../../src/lib/clientActivity.ts";

test("idle reports survive reconnects and new desktop input resumes activity", async () => {
  let now = 0;
  let connected = true;
  let nativeIdle: number | null = null;
  const reports: number[] = [];
  const reporter = createClientActivityReporter({
    now: () => now,
    isConnected: () => connected,
    getSystemIdleSeconds: async () => nativeIdle,
    emit: ({ idleMs }) => reports.push(idleMs),
  });
  await reporter.report();
  now = 300_000;
  connected = false;
  await reporter.report();
  connected = true;
  await reporter.report();
  assert.deepEqual(reports, [0, 300_000]);
  // An idle heartbeat just sent must not throttle the first actual input.
  now += 1;
  reporter.touch();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reports.at(-1), 0);
  nativeIdle = 3;
  now += 30_000;
  await reporter.report();
  assert.equal(reports.at(-1), 3000);
  now += 30_000;
  reporter.touch();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reports.at(-1), 0);
});

test("input during a pending native sample is retained; unmounted reporters send nothing", async () => {
  let now = 0;
  let release!: (idle: number | null) => void;
  const reports: number[] = [];
  const reporter = createClientActivityReporter({
    now: () => now,
    isConnected: () => true,
    getSystemIdleSeconds: () => new Promise((resolve) => (release = resolve)),
    emit: ({ idleMs }) => reports.push(idleMs),
  });
  now = 300_000;
  const pending = reporter.report();
  now += 100;
  reporter.touch();
  release(300);
  await pending;
  assert.deepEqual(reports, [0]);
  const afterUnmount = reporter.report();
  reporter.stop();
  release(0);
  await afterUnmount;
  assert.deepEqual(reports, [0]);
});
