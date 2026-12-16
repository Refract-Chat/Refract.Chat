import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { awaitLoginHandoff } from "../../src/lib/loginHandoff.ts";

const signedIn = { success: true, user: { id: 7 } } as any;
const pending = { success: true, pending: true } as const;
const POLL_MS = 2500;
const TIMEOUT_MS = 5000;

/** a poll that answers from a script, then keeps saying pending */
function scripted(answers: Array<unknown | Error>) {
  const calls: string[] = [];
  const poll = async (verifier: string) => {
    calls.push(verifier);
    const next = answers.shift() ?? pending;
    if (next instanceof Error) throw next;
    return next as any;
  };
  return { poll, calls };
}

describe("awaitLoginHandoff", () => {
  it("keeps waiting while the browser is pending, then signs in with the first real answer", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { poll, calls } = scripted([pending, pending, signedIn]);
    const handoff = awaitLoginHandoff("verifier-1", { poll, pollMs: POLL_MS, timeoutMs: 10_000 });
    await Promise.resolve();
    t.mock.timers.tick(POLL_MS);
    await Promise.resolve();
    t.mock.timers.tick(POLL_MS);
    const outcome = await handoff.outcome;
    assert.deepEqual(outcome, { status: "signed-in", response: signedIn });
    assert.deepEqual(calls, ["verifier-1", "verifier-1", "verifier-1"]);
    t.mock.timers.tick(10_000);
    assert.equal(calls.length, 3, "a completed wait must not keep polling");
  });

  it("stops with a failure when the server refuses the sign-in", async () => {
    const { poll } = scripted([new Error("OAuth error: access_denied")]);
    const outcome = await awaitLoginHandoff("v", { poll }).outcome;
    assert.deepEqual(outcome, { status: "failed", message: "OAuth error: access_denied" });
  });

  it("expires at its deadline even when the next poll would start later", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { poll, calls } = scripted([]);
    const handoff = awaitLoginHandoff("v", { poll, pollMs: 10_000, timeoutMs: TIMEOUT_MS });
    let settled = false;
    void handoff.outcome.then(() => (settled = true));
    await Promise.resolve();
    t.mock.timers.tick(TIMEOUT_MS - 1);
    await Promise.resolve();
    assert.equal(settled, false, "the wait must remain pending before its deadline");
    t.mock.timers.tick(1);
    assert.deepEqual(await handoff.outcome, { status: "timed-out" });
    t.mock.timers.tick(10_000);
    assert.equal(calls.length, 1, "expiry must cancel the next poll");
  });

  it("expires a stalled request and ignores its late answer", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let release!: (value: unknown) => void;
    const poll = () => new Promise<any>((resolve) => (release = resolve));
    const handoff = awaitLoginHandoff("v", { poll, timeoutMs: TIMEOUT_MS });
    t.mock.timers.tick(TIMEOUT_MS);
    assert.deepEqual(await handoff.outcome, { status: "timed-out" });
    release(signedIn);
    await Promise.resolve();
    assert.deepEqual(await handoff.outcome, { status: "timed-out" });
  });

  it("stops polling after pending responses reach the deadline", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { poll, calls } = scripted([]);
    const handoff = awaitLoginHandoff("v", { poll, pollMs: POLL_MS, timeoutMs: TIMEOUT_MS });
    await Promise.resolve();
    t.mock.timers.tick(POLL_MS);
    await Promise.resolve();
    t.mock.timers.tick(POLL_MS);
    assert.deepEqual(await handoff.outcome, { status: "timed-out" });
    assert.equal(calls.length, 2);
    t.mock.timers.tick(TIMEOUT_MS);
    assert.equal(calls.length, 2);
  });

  it("settles as cancelled and makes no further checks", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { poll, calls } = scripted([]);
    const handoff = awaitLoginHandoff("v", { poll, pollMs: POLL_MS, timeoutMs: TIMEOUT_MS });
    await Promise.resolve();
    handoff.cancel();
    assert.deepEqual(await handoff.outcome, { status: "cancelled" });
    t.mock.timers.tick(TIMEOUT_MS * 2);
    assert.equal(calls.length, 1, "a cancelled wait must not keep polling");
  });

  it("ignores a late answer after cancelling", async () => {
    let release!: (value: unknown) => void;
    const poll = () => new Promise<any>((resolve) => (release = resolve));
    const handoff = awaitLoginHandoff("v", { poll, pollMs: 1 });
    handoff.cancel();
    release(signedIn);
    assert.deepEqual(await handoff.outcome, { status: "cancelled" });
  });
});
