import { describe, it } from "mocha";
import assert from "node:assert/strict";

import { LockTimeoutError, withLock } from "../../src/redis/locks";
import { withCopyLock } from "../../src/federation/locks";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("locks shared through Redis", () => {
  it("lets one holder at a time do the work", async () => {
    const order: string[] = [];
    const job = (name: string) =>
      withLock("test:serial", async () => {
        order.push(`${name} start`);
        await sleep(30);
        order.push(`${name} end`);
      });
    await Promise.all([job("a"), job("b")]);
    assert.deepEqual(order.slice(0, 2), [order[0], order[0].replace("start", "end")]);
    assert.equal(order.length, 4);
  });

  it("keeps a lock while long work runs, past its first expiry", async () => {
    let overlapped = false;
    let inside = false;
    const job = () =>
      withLock(
        "test:renewed",
        async () => {
          if (inside) overlapped = true;
          inside = true;
          await sleep(250);
          inside = false;
        },
        { ttlMs: 90 },
      );
    await Promise.all([job(), job()]);
    assert.equal(overlapped, false);
  });

  it("gives up waiting after a while", async () => {
    const holding = withLock("test:busy", () => sleep(200));
    await sleep(10);
    await assert.rejects(
      withLock("test:busy", async () => undefined, { waitMs: 50 }),
      (error: unknown) => error instanceof LockTimeoutError,
    );
    await holding;
  });

  it("releases the lock when the work fails", async () => {
    await assert.rejects(
      withLock("test:failing", () => Promise.reject(new Error("boom"))),
      /boom/,
    );
    assert.equal(await withLock("test:failing", async () => "again", { waitMs: 50 }), "again");
  });

  it("queues work on one copy behind itself, and runs work on others alongside", async () => {
    const order: string[] = [];
    const work = (key: string, name: string, ms: number) =>
      withCopyLock(key, async () => {
        order.push(`${name}+`);
        await sleep(ms);
        order.push(`${name}-`);
      });
    await Promise.all([work("server:a", "a1", 40), work("server:a", "a2", 0), work("server:b", "b", 0)]);
    assert.ok(order.indexOf("a1-") < order.indexOf("a2+"));
    assert.ok(order.indexOf("b-") < order.indexOf("a1-"));
  });
});
