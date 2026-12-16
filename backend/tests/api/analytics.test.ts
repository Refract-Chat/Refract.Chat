import { after, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import UserService from "../../src/services/user";
import AnalyticsService from "../../src/services/analytics";

describe("instance analytics admin API", () => {
  let server: Awaited<ReturnType<typeof createTestServer>>;
  let admin: Awaited<ReturnType<typeof createTestUser>>;
  let otherAdmin: Awaited<ReturnType<typeof createTestUser>>;
  let mod: Awaited<ReturnType<typeof createTestUser>>;
  let user: Awaited<ReturnType<typeof createTestUser>>;

  before(async () => {
    server = await createTestServer();
  });
  after(() => {
    server.io.close();
    server.httpServer.close();
  });
  beforeEach(async () => {
    AnalyticsService.invalidateCache();
    admin = await createTestUser("analytics-admin@test.com");
    otherAdmin = await createTestUser("analytics-other@test.com");
    mod = await createTestUser("analytics-mod@test.com");
    user = await createTestUser("analytics-user@test.com");
    await UserService.setInstanceRole(admin.id, "ADMIN");
    await UserService.setInstanceRole(otherAdmin.id, "ADMIN");
    await UserService.setInstanceRole(mod.id, "MOD");
  });

  it("restricts all telemetry and customization endpoints to instance admins", async () => {
    const unauthenticated = await apiFetch(server.baseUrl, "/admin/analytics");
    assert.equal(unauthenticated.res.status, 401);
    for (const token of [mod.token, user.token]) {
      for (const [path, method, body] of [
        ["/admin/analytics", "GET", undefined],
        ["/admin/analytics/settings", "PATCH", { enabled: false }],
        ["/admin/analytics/preferences", "PATCH", { widgets: [] }],
      ] as const) {
        const { res } = await apiFetch(server.baseUrl, path, { token, method, body });
        assert.equal(res.status, 403, `${method} ${path}`);
      }
    }
  });

  it("returns a no-store dashboard and persists only the current administrator's layout", async () => {
    const { res, json } = await apiFetch(server.baseUrl, "/admin/analytics?range=7d", { token: admin.token });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(json.dashboard.range, "7d");
    assert.equal(json.dashboard.totals.users, 4);
    assert.ok(Array.isArray(json.dashboard.series));
    assert.equal(json.dashboard.settings.enabled, true);

    const saved = await apiFetch(server.baseUrl, "/admin/analytics/preferences", {
      method: "PATCH",
      token: admin.token,
      body: { widgets: ["cpu", "avatars"], chartStyle: "line", range: "30d" },
    });
    assert.equal(saved.res.status, 200);
    const own = await apiFetch(server.baseUrl, "/admin/analytics", { token: admin.token });
    assert.deepEqual(own.json.dashboard.preferences.widgets, ["cpu", "avatars"]);
    assert.equal(own.json.dashboard.range, "30d");
    const other = await apiFetch(server.baseUrl, "/admin/analytics", { token: otherAdmin.token });
    assert.equal(other.json.dashboard.range, "24h");
    assert.equal(other.json.dashboard.preferences.chartStyle, "area");
  });

  it("rejects invalid ranges, collection values, and attempts to choose another user's preferences", async () => {
    for (const [path, method, body] of [
      ["/admin/analytics?range=year", "GET", undefined],
      ["/admin/analytics?range=7d&range=24h", "GET", undefined],
      ["/admin/analytics/settings", "PATCH", { retentionDays: 999 }],
      ["/admin/analytics/settings", "PATCH", { enabled: "false" }],
      ["/admin/analytics/preferences", "PATCH", { userId: otherAdmin.id, widgets: [] }],
    ] as const) {
      const { res, json } = await apiFetch(server.baseUrl, path, { token: admin.token, method, body });
      assert.equal(res.status, 400);
      assert.equal(json.error.code, "invalid_parameters");
    }
    const saved = await apiFetch(server.baseUrl, "/admin/analytics/settings", {
      method: "PATCH",
      token: admin.token,
      body: { regions: false, retentionDays: 14 },
    });
    assert.equal(saved.res.status, 200);
    assert.equal(saved.json.settings.regions, false);
    assert.equal(saved.json.settings.retentionDays, 14);
    const originalStats = await apiFetch(server.baseUrl, "/admin/stats", { token: mod.token });
    assert.equal(originalStats.res.status, 200);
    assert.equal(originalStats.json.stats.totalUsers, 4);
  });
});
