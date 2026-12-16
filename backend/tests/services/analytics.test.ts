import { beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import database from "../../models";
import AnalyticsService, { AnalyticsSampleInput, AnalyticsValidationError } from "../../src/services/analytics";
import { resetTestDatabase } from "../setup";

// This suite can run with --no-config and NODE_ENV=test: it never needs Redis or live storage.
describe("instance analytics persistence and aggregation", () => {
  beforeEach(async () => {
    await resetTestDatabase(database.sequelize);
    AnalyticsService.invalidateCache();
  });

  const sample = (overrides: Partial<AnalyticsSampleInput> = {}): AnalyticsSampleInput => ({
    nodeId: "worker-a",
    capturedAt: new Date(Math.floor(Date.now() / 300_000) * 300_000 - 60_000),
    intervalSeconds: 60,
    platform: "linux",
    arch: "x64",
    nodeVersion: "v22.0.0",
    cpuCount: 4,
    uptimeSeconds: 100,
    messagesCreated: 2,
    usersCreated: 1,
    uploadsCreated: 0,
    reactionsCreated: 3,
    httpRequests: 100,
    httpErrors: 2,
    httpLatencyMeanMs: 10,
    socketConnections: 2,
    connectedUsers: 1,
    socketConnects: 2,
    socketDisconnects: 0,
    pingMeanMs: 10,
    pingSamples: 2,
    pingMaxMs: 20,
    processCpuPercent: 20,
    processRssBytes: 1024,
    regions: [{ label: "Australia", count: 2 }],
    ...overrides,
  });

  it("sums process counters, weights latency, sums concurrent sockets and preserves gaps", async () => {
    await AnalyticsService.writeSample(sample());
    await AnalyticsService.writeSample(
      sample({
        nodeId: "worker-b",
        messagesCreated: 3,
        httpRequests: 10,
        httpLatencyMeanMs: 100,
        socketConnections: 3,
        pingMeanMs: 100,
        pingSamples: 1,
        pingMaxMs: 200,
        processCpuPercent: 40,
      }),
    );
    const dashboard = await AnalyticsService.getDashboard(1, { range: "24h" });
    const points = dashboard.series.filter((point) => point.samples);
    assert.equal(points.length, 1);
    const point = points[0];
    assert.equal(point.samples, 2);
    assert.equal(point.messages, 5);
    assert.equal(point.requests, 110);
    assert.ok(Math.abs(point.requestLatencyMs! - 2000 / 110) < 0.00001);
    assert.equal(point.activeSockets, 5);
    assert.equal(point.onlineUsers, 2);
    assert.equal(point.pingMs, 40);
    assert.equal(point.pingMaxMs, 200);
    assert.equal(point.processCpuPercent, 30);
    assert.equal(dashboard.nodes.length, 2);
    assert.deepEqual(dashboard.breakdowns.regions, [{ key: "Australia", label: "Australia", value: 4 }]);
    assert.ok(dashboard.series.some((entry) => entry.samples === 0 && entry.messages === null));
    assert.ok(dashboard.series.length <= 290);
    assert.ok(dashboard.latestSampleAt);
  });

  it("charts a window of its own in buckets fine enough to see it", async () => {
    const capturedAt = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 5 * 60_000);
    await AnalyticsService.writeSample(sample({ capturedAt, eventLoopLagMaxMs: 61_000 }));
    const end = Date.now();
    const start = end - 30 * 60_000;
    const dashboard = await AnalyticsService.getDashboard(1, { start: String(start), end: String(end) });
    assert.equal(dashboard.range, null);
    assert.equal(dashboard.bucketMinutes, 1);
    assert.equal(dashboard.start, new Date(start).toISOString());
    assert.ok(dashboard.series.length <= 31);
    const point = dashboard.series.find((entry) => entry.samples)!;
    assert.equal(point.timestamp, capturedAt.toISOString());
    assert.equal(point.eventLoopDelayMaxMs, 61_000);

    // too short to chart is widened to ten minutes; the future is not charted
    const short = await AnalyticsService.getDashboard(1, { start: end - 60_000, end: end + 3_600_000 });
    assert.ok(Date.parse(short.end) <= Date.now());
    assert.equal(Date.parse(short.end) - Date.parse(short.start), 10 * 60_000);
    // the presets keep their bucket sizes
    assert.equal((await AnalyticsService.getDashboard(1, { range: "1h" })).bucketMinutes, 1);
    assert.ok((await AnalyticsService.getDashboard(1, { range: "30m" })).series.length <= 31);
    assert.equal((await AnalyticsService.getDashboard(1, { range: "7d" })).bucketMinutes, 30);
    assert.equal((await AnalyticsService.getDashboard(1, { range: "90d" })).bucketMinutes, 360);
    for (const window of [{ start: "soon", end }, { start: end, end: start }, { start }, { start: [1, 2], end }]) {
      await assert.rejects(() => AnalyticsService.getDashboard(1, window), AnalyticsValidationError);
    }
  });

  it("does not count sample retries twice and keeps missing measurements null", async () => {
    await AnalyticsService.writeSample(sample({ pingSamples: 0, pingMeanMs: null }));
    await AnalyticsService.writeSample(sample({ pingSamples: 0, pingMeanMs: null }));
    assert.equal(await database.AnalyticsSample.count(), 1);
    const point = (await AnalyticsService.getDashboard(1)).series.find((entry) => entry.samples)!;
    assert.equal(point.messages, 2);
    assert.equal(point.pingMs, null);
    assert.equal(point.hostCpuPercent, null);
  });

  it("applies collection toggles before persistence and keeps regions independent", async () => {
    const settings = await AnalyticsService.updateSettings({
      activity: false,
      connections: false,
      serverMetrics: false,
    });
    assert.equal(settings.activity, false);
    assert.equal(settings.enabled, true);
    await AnalyticsService.writeSample(sample());
    const row = await database.AnalyticsSample.findOne({ raw: true });
    assert.equal(row.messagesCreated, null);
    assert.equal(row.httpRequests, null);
    assert.equal(row.socketConnections, null);
    assert.equal(row.processCpuPercent, null);
    assert.equal(row.platform, null);
    assert.ok(row.regions);
    await AnalyticsService.updateSettings({ enabled: false });
    await AnalyticsService.writeSample(sample({ nodeId: "disabled-worker" }));
    assert.equal(await database.AnalyticsSample.count(), 1);
  });

  it("validates collection settings and bounds retention", async () => {
    for (const value of [
      { retentionDays: 0 },
      { retentionDays: 366 },
      { retentionDays: 1.5 },
      { enabled: "false" },
      { surprise: true },
      [],
    ]) {
      await assert.rejects(() => AnalyticsService.updateSettings(value), AnalyticsValidationError);
    }
    assert.equal((await AnalyticsService.updateSettings({ retentionDays: 365 })).retentionDays, 365);
    await assert.rejects(() => AnalyticsService.getDashboard(1, { range: ["24h", "7d"] }), AnalyticsValidationError);
  });

  it("purges expired history when retention changes, including while paused", async () => {
    const now = Date.now();
    await database.AnalyticsSample.bulkCreate([
      {
        nodeId: "old",
        bucketMs: now - 3 * 86_400_000,
        capturedAt: new Date(now - 3 * 86_400_000),
        intervalSeconds: 60,
      },
      { nodeId: "recent", bucketMs: now - 60_000, capturedAt: new Date(now - 60_000), intervalSeconds: 60 },
    ]);
    await AnalyticsService.updateSettings({ retentionDays: 1, enabled: false });
    assert.equal(await database.AnalyticsSample.count(), 1);
    assert.equal((await database.AnalyticsSample.findOne()).nodeId, "recent");
  });

  it("persists each administrator's ordered layout separately and permits hiding every widget", async () => {
    const first = await database.User.create({ guid: "admin-a", username: "admin-a" });
    const second = await database.User.create({ guid: "admin-b", username: "admin-b" });
    await AnalyticsService.updatePreferences(first.id, { widgets: ["memory", "cpu"], range: "7d", autoRefresh: false });
    assert.deepEqual((await AnalyticsService.getPreferences(first.id)).widgets, ["memory", "cpu"]);
    assert.equal((await AnalyticsService.getPreferences(first.id)).autoRefresh, false);
    assert.equal((await AnalyticsService.getPreferences(second.id)).range, "24h");
    await AnalyticsService.updatePreferences(first.id, { widgets: [] });
    assert.deepEqual((await AnalyticsService.getPreferences(first.id)).widgets, []);
    // a layout saved before a widget existed shows it, rather than taking it as hidden
    await database.AnalyticsDashboard.update({ widgets: ["memory", "cpu"] }, { where: { userId: first.id } });
    assert.deepEqual((await AnalyticsService.getPreferences(first.id)).widgets, ["memory", "cpu", "calls", "redis"]);
    for (const invalid of [
      { widgets: ["cpu", "cpu"] },
      { userId: second.id },
      { chartStyle: "pie" },
      { autoRefresh: 0 },
    ])
      await assert.rejects(() => AnalyticsService.updatePreferences(first.id, invalid), AnalyticsValidationError);
  });

  it("reports default profile shapes without returning profile contents", async () => {
    await database.User.bulkCreate([
      { guid: "shape-a", username: "private-a", avatarShape: null },
      { guid: "shape-b", username: "private-b", avatarShape: "circle" },
      { guid: "shape-c", username: "private-c", avatarShape: "hexagon" },
    ]);
    const dashboard = await AnalyticsService.getDashboard(1);
    assert.equal(dashboard.totals.users, 3);
    assert.deepEqual(dashboard.breakdowns.avatarShapes, [
      { key: "circle", label: "circle", value: 2 },
      { key: "hexagon", label: "hexagon", value: 1 },
    ]);
    assert.ok(!JSON.stringify(dashboard).includes("private-a"));
    await AnalyticsService.updateSettings({ profiles: false });
    assert.deepEqual((await AnalyticsService.getDashboard(1)).breakdowns.avatarShapes, []);
  });

  it("pages region samples sharing a timestamp without losing or repeating rows", async () => {
    const capturedAt = sample().capturedAt;
    const bucketMs = capturedAt.getTime();
    await database.AnalyticsSample.bulkCreate(
      Array.from({ length: 2001 }, (_, index) => ({
        nodeId: `node-${index}`,
        capturedAt,
        bucketMs,
        intervalSeconds: 60,
        regions: [{ label: "Europe", count: 1 }],
      })),
    );
    const dashboard = await AnalyticsService.getDashboard(1);
    assert.deepEqual(dashboard.breakdowns.regions, [{ key: "Europe", label: "Europe", value: 2001 }]);
  });
});
