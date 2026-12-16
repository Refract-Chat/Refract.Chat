import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach, describe, it } from "mocha";
import { Sequelize, DataTypes } from "sequelize";
import type { Server } from "socket.io";
import type { IAnalyticsSettings } from "@refract-chat/sdk";
import {
  attachAnalyticsActivityHooks,
  startAnalyticsCollector,
  timezoneRegion,
  type AnalyticsCollector,
} from "../../src/services/analyticsCollector";

const enabled: IAnalyticsSettings = {
  enabled: true,
  activity: true,
  connections: true,
  regions: true,
  serverMetrics: true,
  profiles: true,
  retentionDays: 30,
};

function fakeServer() {
  return Object.assign(new EventEmitter(), { sockets: { sockets: new Map() } }) as unknown as Server;
}

function fakeSocket(userId: number, timezone: unknown) {
  return Object.assign(new EventEmitter(), {
    data: { userId },
    connected: true,
    conn: new EventEmitter(),
    handshake: { auth: { timezone, token: "private-token" }, address: "192.0.2.1" },
  });
}

describe("isolated analytics collector", () => {
  const collectors: AnalyticsCollector[] = [];
  afterEach(() => {
    for (const collector of collectors.splice(0)) collector.stop();
  });

  async function setup() {
    const io = fakeServer();
    const samples: any[] = [];
    const warnings: string[] = [];
    let settings = { ...enabled };
    let fail = false;
    const options = {
      getSettings: async () => {
        if (fail) throw new Error("unavailable");
        return settings;
      },
      persistSample: async (sample: unknown) => {
        samples.push(sample);
      },
      warn: (message: string) => {
        warnings.push(message);
      },
    };
    const collector = startAnalyticsCollector(io, options);
    collectors.push(collector);
    await collector.ready;
    return {
      io,
      samples,
      warnings,
      collector,
      options,
      setSettings: (value: Partial<IAnalyticsSettings>) => {
        settings = { ...settings, ...value };
      },
      setFail: (value: boolean) => {
        fail = value;
      },
    };
  }

  it("validates untrusted timezones and stores only an allowlisted area", () => {
    assert.equal(timezoneRegion("Australia/Perth"), "Australia");
    assert.equal(timezoneRegion("America/New_York"), "America");
    assert.equal(timezoneRegion("US/Pacific"), "America");
    assert.equal(timezoneRegion("UTC"), "UTC");
    assert.equal(timezoneRegion("<script>alert(1)</script>"), "Unknown");
    assert.equal(timezoneRegion({ timezone: "Europe/London" }), "Unknown");
    assert.equal(timezoneRegion("A".repeat(1000)), "Unknown");
  });

  it("counts authenticated connections, deduplicates local users and measures real heartbeat pairs", async () => {
    const { io, samples, collector } = await setup();
    const first = fakeSocket(7, "Australia/Perth");
    const second = fakeSocket(7, "Australia/Sydney");
    io.emit("connection", first as any);
    io.emit("connection", second as any);
    io.emit("connection", fakeSocket(0, "Europe/London") as any);
    first.conn.emit("packet", { type: "pong" }); // Unsolicited pong must not count.
    first.conn.emit("packetCreate", { type: "ping" });
    first.conn.emit("packet", { type: "pong" });
    first.conn.emit("packet", { type: "pong" });
    await collector.sampleNow();
    assert.equal(samples[0].socketConnections, 2);
    assert.equal(samples[0].connectedUsers, 1);
    assert.equal(samples[0].socketConnects, 2);
    assert.equal(samples[0].pingSamples, 1);
    assert.ok(samples[0].pingMeanMs >= 0);
    assert.equal(samples[0].pingMeanMs, samples[0].pingMaxMs);
    assert.deepEqual(samples[0].regions, [{ label: "Australia", count: 2 }]);
    const persisted = JSON.stringify(samples);
    for (const sensitive of ["Australia/Perth", "private-token", "192.0.2.1", '"userId"'])
      assert.equal(persisted.includes(sensitive), false);
    first.connected = false;
    first.emit("disconnect");
    await collector.sampleNow();
    assert.equal(samples[1].socketConnections, 1);
    assert.equal(samples[1].socketDisconnects, 1);
    assert.equal(samples[1].socketConnects, 0);
    assert.equal(first.conn.listenerCount("packet"), 0);
  });

  it("counts each completed/aborted HTTP response once and treats 4xx/5xx as errors", async () => {
    const { samples, collector } = await setup();
    for (const [statusCode, aborted] of [
      [200, false],
      [403, false],
      [500, false],
      [200, true],
    ] as const) {
      const response = Object.assign(new EventEmitter(), { statusCode, writableFinished: !aborted });
      let nextCalled = false;
      collector.middleware({} as any, response as any, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, true);
      response.emit(aborted ? "close" : "finish");
      response.emit("close");
    }
    await collector.sampleNow();
    assert.equal(samples[0].httpRequests, 4);
    assert.equal(samples[0].httpErrors, 3);
    assert.ok(samples[0].httpLatencyMeanMs >= 0);
    assert.ok(samples[0].processRssBytes > 0);
    assert.ok(samples[0].hostMemoryTotalBytes > 0);
    assert.ok(samples[0].cpuCount > 0);
    assert.ok(samples[0].uptimeSeconds > 0);
  });

  it("drops disabled categories and clears counts before collection is re-enabled", async () => {
    const { io, samples, collector, setSettings } = await setup();
    collector.recordActivity("messagesCreated", 10);
    setSettings({ activity: false, connections: false, regions: false, serverMetrics: false });
    await collector.sampleNow();
    assert.equal(samples[0].messagesCreated, null);
    assert.equal(samples[0].httpRequests, null);
    assert.equal(samples[0].socketConnections, null);
    assert.equal(samples[0].processRssBytes, null);
    assert.equal(samples[0].regions, null);
    collector.recordActivity("messagesCreated", 20);
    io.emit("connection", fakeSocket(1, "Europe/London") as any);
    setSettings({ activity: true, connections: true });
    await collector.sampleNow();
    assert.equal(samples[1].messagesCreated, null);
    assert.equal(samples[1].socketConnects, null);
    assert.equal(samples[1].socketConnections, 1);
    setSettings({ enabled: false });
    await collector.sampleNow();
    assert.equal(samples.length, 2);
  });

  it("counts committed model inserts, respects outer transactions and avoids duplicate bulk hooks", async () => {
    const { collector, samples } = await setup();
    const hooks = new Map<string, Function>();
    const model = {
      addHook: (type: string, _name: string, handler: Function) => hooks.set(type, handler),
      removeHook: (type: string) => hooks.delete(type),
    };
    const detach = attachAnalyticsActivityHooks({ Message: model }, collector);
    const commits: Function[] = [];
    const outer = { afterCommit: (fn: Function) => commits.push(fn) };
    const inner = {
      parent: outer,
      afterCommit: () => {
        throw new Error("Used savepoint instead of outer transaction");
      },
    };
    hooks.get("afterCreate")!({}, { transaction: inner });
    await collector.sampleNow();
    assert.equal(samples[0].messagesCreated, 0);
    commits[0]();
    hooks.get("afterCreate")!({}, {});
    hooks.get("afterBulkCreate")!([{}, {}], {});
    hooks.get("afterBulkCreate")!([{}, {}], { individualHooks: true });
    hooks.get("afterBulkCreate")!([{}, {}], { ignoreDuplicates: true });
    await collector.sampleNow();
    assert.equal(samples[1].messagesCreated, 4);
    detach();
    assert.equal(hooks.size, 0);
  });

  it("contains sampling failures and recovers without replaying stale counters", async () => {
    const { collector, samples, warnings, setFail } = await setup();
    collector.recordActivity("messagesCreated", 3);
    setFail(true);
    await collector.sampleNow();
    await collector.sampleNow();
    assert.equal(samples.length, 0);
    assert.equal(warnings.length, 1);
    setFail(false);
    await collector.sampleNow();
    assert.equal(samples[0].messagesCreated, null);
    await collector.sampleNow();
    assert.equal(samples[1].messagesCreated, 0);
  });

  it("counts real SQLite transactions only after commit, and excludes rolled back writes", async () => {
    const { collector, samples } = await setup();
    const database = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
    const Message = database.define("Message", { body: DataTypes.TEXT });
    const detach = attachAnalyticsActivityHooks({ Message }, collector);
    try {
      await database.sync();
      await database.transaction(async (transaction) => {
        await Message.create({ body: "committed" }, { transaction });
        await collector.sampleNow();
        assert.equal(samples[0].messagesCreated, 0);
      });
      await assert.rejects(
        database.transaction(async (transaction) => {
          await Message.create({ body: "rolled back" }, { transaction });
          throw new Error("rollback");
        }),
        /rollback/,
      );
      await database.transaction(async (outer) => {
        await assert.rejects(
          database.transaction({ transaction: outer }, async (inner) => {
            await Message.create({ body: "rolled back savepoint" }, { transaction: inner });
            throw new Error("savepoint rollback");
          }),
          /savepoint rollback/,
        );
      });
      await Message.bulkCreate([{ body: "one" }, { body: "two" }], { individualHooks: true });
      await Message.bulkCreate([{ body: "three" }, { body: "four" }]);
      await collector.sampleNow();
      assert.equal(await Message.count(), 5);
      assert.equal(samples[1].messagesCreated, 5);
    } finally {
      detach();
      await database.close();
    }
  });

  it("starts safely when settings storage is unavailable and leaves HTTP requests functional", async () => {
    const io = fakeServer();
    const collector = startAnalyticsCollector(io, {
      getSettings: async () => {
        throw new Error("missing analytics migration");
      },
      persistSample: async () => {
        assert.fail("Unavailable settings must never permit persistence");
      },
    });
    collectors.push(collector);
    await collector.ready;
    let handled = false;
    collector.middleware({} as any, {} as any, () => {
      handled = true;
    });
    assert.equal(handled, true);
    await collector.sampleNow();
  });

  it("uses one collector per server, collapses overlapping samples and removes hooks on shutdown", async () => {
    const { io, collector, options, samples } = await setup();
    assert.equal(startAnalyticsCollector(io, options), collector);
    const socket = fakeSocket(1, "UTC");
    io.emit("connection", socket as any);
    await Promise.all([collector.sampleNow(), collector.sampleNow()]);
    assert.equal(samples.length, 1);
    collector.stop();
    collector.stop();
    assert.equal(io.listenerCount("connection"), 0);
    assert.equal(socket.conn.listenerCount("packet"), 0);
    assert.equal(socket.listenerCount("disconnect"), 0);
    await collector.sampleNow();
    assert.equal(samples.length, 1);
  });
});
