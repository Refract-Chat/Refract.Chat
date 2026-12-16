import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { api } from "@refract-chat/sdk";
import { liveChannelStore } from "../../src/lib/stores/liveChannelStore.ts";

beforeEach((t) => {
  liveChannelStore.clear();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => liveChannelStore.clear());
});

test("a failed initial roster load retries even without another socket connection", async (t) => {
  let reads = 0;
  t.mock.method(api.live, "getServersLiveData", async () => {
    if (++reads === 1) throw new Error("temporary startup outage");
    return { success: true, channels: [{ channelId: 12, serverId: 4, users: [{ id: 7 }], lastUpdated: 100 }] } as any;
  });
  t.mock.method(api.live, "getPrivateLiveData", async () => ({ success: true, channels: [] }));
  await liveChannelStore.loadServers();
  assert.equal(liveChannelStore.get(12), undefined);
  t.mock.timers.tick(2_000);
  t.mock.timers.tick(250);
  await setImmediate();
  assert.equal(reads, 2);
  assert.equal(liveChannelStore.get(12)?.users?.[0].id, 7);
});

test("a failed load from a cleared session cannot schedule new roster requests", async (t) => {
  let reject!: (error: Error) => void;
  let reads = 0;
  t.mock.method(api.live, "getServersLiveData", () => {
    reads++;
    return new Promise((_resolve, fail) => {
      reject = fail;
    });
  });
  const pending = liveChannelStore.loadServers();
  liveChannelStore.clear();
  reject(new Error("old account's request"));
  await pending;
  t.mock.timers.tick(2_000);
  t.mock.timers.tick(250);
  await setImmediate();
  assert.equal(reads, 1);
});
