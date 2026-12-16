import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "mocha";
import { waitForVoiceAuthorization } from "../src/voiceAuthorization.js";

const room = () => Object.assign(new EventEmitter(), { localParticipant: { permissions: { canSubscribe: false } } });

describe("shared voice authorization", () => {
  it("captures no authorization until the grant arrives and releases its subscriptions", async () => {
    const call = room();
    let granted = false;
    const waiting = waitForVoiceAuthorization(call, new AbortController().signal).then(() => {
      granted = true;
    });
    call.emit("participantPermissionsChanged");
    await Promise.resolve();
    assert.equal(granted, false);
    call.localParticipant.permissions.canSubscribe = true;
    call.emit("participantPermissionsChanged");
    await waiting;
    assert.deepEqual(call.eventNames(), []);
  });

  for (const reason of ["abort", "disconnect", "timeout"] as const) {
    it(`cleans up on ${reason}`, async () => {
      const call = room();
      const abort = new AbortController();
      const waiting = waitForVoiceAuthorization(call, abort.signal, reason === "timeout" ? 1 : 20_000);
      const rejected = assert.rejects(waiting, reason === "abort" ? { name: "AbortError" } : Error);
      if (reason === "abort") abort.abort();
      if (reason === "disconnect") call.emit("disconnected");
      await rejected;
      assert.deepEqual(call.eventNames(), []);
    });
  }

  it("accepts a pre-existing grant unless the session has been cancelled", async () => {
    const call = room();
    call.localParticipant.permissions.canSubscribe = true;
    const abort = new AbortController();
    await waitForVoiceAuthorization(call, abort.signal);
    assert.deepEqual(call.eventNames(), []);
    abort.abort();
    await assert.rejects(waitForVoiceAuthorization(call, abort.signal), { name: "AbortError" });
    assert.deepEqual(call.eventNames(), []);
  });
});
