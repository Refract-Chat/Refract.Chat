import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { api, SocketEventType, type IServer } from "@refract-chat/sdk";

import { batchStores, createKeyedStore } from "../../src/lib/stores/dataStore.ts";
import { dispatch, SOCKET_EVENT_OWNERS, storeRoutes } from "../../src/lib/stores/dispatch.ts";
import { fetchScheduler, RESOURCES } from "../../src/lib/stores/fetchScheduler.ts";
import { dataStores } from "../../src/lib/stores/index.ts";
import { channelStore } from "../../src/lib/stores/channelStore.ts";
import { serverStore } from "../../src/lib/stores/serverStore.ts";

const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

describe("fetch scheduler", () => {
  afterEach(() => fetchScheduler.clear());

  it("reads a resource once for a burst of invalidations, and once more for one during the read", async () => {
    const reads: unknown[] = [];
    const answers = new Map<unknown, () => void>();
    fetchScheduler.register(
      RESOURCES.serverMembers,
      (key) => {
        reads.push(key);
        return new Promise<void>((resolve) => answers.set(key, resolve));
      },
      { delay: 0 },
    );
    fetchScheduler.invalidate(RESOURCES.serverMembers, 5);
    fetchScheduler.invalidate(RESOURCES.serverMembers, 5);
    fetchScheduler.invalidate(RESOURCES.serverMembers, 6);
    await settle();
    assert.deepEqual(reads, [5, 6]);

    // changed again while read: one more read once this one is answered, however often it is asked
    fetchScheduler.invalidate(RESOURCES.serverMembers, 5);
    fetchScheduler.invalidate(RESOURCES.serverMembers, 5);
    answers.get(5)!();
    answers.get(6)!();
    await settle();
    await settle();
    assert.deepEqual(reads, [5, 6, 5]);
    answers.get(5)!();
    await settle();
    assert.equal(fetchScheduler.isPending(RESOURCES.serverMembers, 5), false);
  });

  it("drops reads waiting when cleared", async () => {
    let reads = 0;
    fetchScheduler.register(
      RESOURCES.calendarInvitations,
      async () => {
        reads++;
      },
      { delay: 0 },
    );
    fetchScheduler.invalidate(RESOURCES.calendarInvitations);
    fetchScheduler.clear();
    await settle();
    assert.equal(reads, 0);
    assert.equal(fetchScheduler.isPending(RESOURCES.calendarInvitations), false);
  });
});

describe("socket event dispatch", () => {
  it("gives every event an owner, and only data events to the stores", () => {
    const routes = storeRoutes(dataStores, { userId: 1 });
    for (const event of routes.keys()) {
      if (event === "connect") continue;
      assert.equal(
        SOCKET_EVENT_OWNERS[event as keyof typeof SOCKET_EVENT_OWNERS],
        "stores",
        `${event} is followed by a store`,
      );
    }
    for (const [event, owner] of Object.entries(SOCKET_EVENT_OWNERS)) {
      if (owner === "stores") assert.ok(routes.has(event), `${event} is owned by the stores but none follows it`);
    }
  });

  it("tells each store's readers once after every store has applied an event", () => {
    const first = createKeyedStore<number, number>();
    const second = createKeyedStore<number, number>();
    let told = 0;
    first.subscribe(() => told++);
    second.subscribe(() => told++);
    dispatch(
      [
        () => {
          first.set(1, 1);
          first.set(2, 2);
        },
        () => second.set(1, 1),
      ],
      {},
    );
    assert.equal(told, 2);

    // a batch inside a batch still tells once, at the end
    batchStores(() => first.batch(() => first.set(3, 3)));
    assert.equal(told, 3);
  });
});

describe("access changes", () => {
  const getUserServers = api.server.getUserServers;
  const getServerChannels = api.server.getServerChannels;
  afterEach(() => {
    api.server.getUserServers = getUserServers;
    api.server.getServerChannels = getServerChannels;
    fetchScheduler.clear();
    serverStore.clear();
    channelStore.clear();
  });

  const listed = (id: number) => ({ id, name: `server${id}`, members: [] }) as unknown as IServer;

  it("reads nothing but what was counted when this user's access to a server changes", async () => {
    api.server.getUserServers = (async () => ({ servers: [listed(5)] })) as any;
    await serverStore.load();
    let layoutReads = 0;
    api.server.getServerChannels = (async () => {
      layoutReads++;
      return { channels: [], categories: [] };
    }) as any;
    let serverReads = 0;
    api.server.getUserServers = (async () => {
      serverReads++;
      return { servers: [listed(5)] };
    }) as any;

    channelStore.events()[SocketEventType.USER_PERMISSIONS_CHANGED]({ serverId: 5, visible: true });
    assert.equal(fetchScheduler.isPending(RESOURCES.unread), true);
    assert.equal(fetchScheduler.isPending(RESOURCES.calendar, 5), true);
    assert.equal(fetchScheduler.isPending(RESOURCES.servers), false, "a server already listed is not read again");
    await settle(80);
    assert.equal(serverReads, 0);
    assert.equal(layoutReads, 0, "the layout comes with its own event");
  });

  it("drops a server this user can no longer see, and reads the list for one they can see again", async () => {
    api.server.getUserServers = (async () => ({ servers: [listed(5)] })) as any;
    await serverStore.load();
    channelStore.events()[SocketEventType.USER_PERMISSIONS_CHANGED]({ serverId: 5, visible: false });
    assert.equal(serverStore.get(5), undefined);

    channelStore.events()[SocketEventType.USER_PERMISSIONS_CHANGED]({ serverId: 5, visible: true });
    assert.equal(fetchScheduler.isPending(RESOURCES.servers), true);
    await settle(80);
    assert.equal(serverStore.get(5)?.id, 5);
  });
});
