import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sendNonces } from "../../src/lib/sendNonce.ts";

describe("send nonces", () => {
  it("keeps a message's nonce when it is sent again after failing", () => {
    const first = sendNonces.take(1, "hello", [3], null);
    first.failed();
    const again = sendNonces.take(1, "hello", [3], null);
    assert.equal(again.nonce, first.nonce);
    again.sent();
    assert.notEqual(sendNonces.take(1, "hello", [3], null).nonce, first.nonce);
  });

  it("gives anything changed about a message a nonce of its own", () => {
    const first = sendNonces.take(2, "hello", undefined, null);
    first.failed();
    for (const changed of [
      sendNonces.take(2, "hello!", undefined, null),
      sendNonces.take(3, "hello", undefined, null),
      sendNonces.take(2, "hello", [1], null),
      sendNonces.take(2, "hello", undefined, 9),
    ]) {
      assert.notEqual(changed.nonce, first.nonce);
    }
  });

  it("names every message differently", () => {
    const nonces = new Set(Array.from({ length: 50 }, () => sendNonces.take(4, "same", undefined, null).nonce));
    assert.equal(nonces.size, 50);
  });
});
