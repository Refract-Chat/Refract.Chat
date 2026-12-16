import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";
import database from "../../models";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;

let owner: TestUser;
let alice: TestUser;
let serverId: number;
let generalId: number;
let otherId: number;
let roles: Record<string, { id: number }>;

const send = (user: TestUser, channelId: number, content: string) =>
  apiFetch(baseUrl, `/message/channel/${channelId}`, { method: "POST", token: user.token, body: { content } });

const setServer = (user: TestUser, body: Record<string, unknown>, id = serverId) =>
  apiFetch(baseUrl, `/notifications/server/${id}`, { method: "PATCH", token: user.token, body });

const setChannel = (user: TestUser, channelId: number, body: Record<string, unknown>) =>
  apiFetch(baseUrl, `/notifications/channel/${channelId}`, { method: "PATCH", token: user.token, body });

const counts = async (user: TestUser) => {
  const { res, json } = await apiFetch(baseUrl, "/read", { token: user.token });
  assert.strictEqual(res.status, 200);
  return json;
};

describe("notification settings", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser("notify-owner@test.com");
    alice = await createTestUser("notify-alice@test.com");

    const { json } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "notify server" },
    });
    serverId = json.server.id;
    generalId = json.channels.text.id;

    const { json: other } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "other", type: "SERVER_TEXT" },
    });
    otherId = other.channel.id;

    await joinServer(baseUrl, serverId, owner.token, alice.token);

    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: owner.token });
    roles = Object.fromEntries(rolesJson.roles.map((role: any) => [role.systemKey ?? role.name, role]));
  });

  after(() => {
    httpServer.close();
  });

  it("stores a server's settings only while they differ from the defaults", async () => {
    const { json: empty } = await apiFetch(baseUrl, "/notifications", { token: alice.token });
    assert.deepStrictEqual(empty.servers, []);
    assert.deepStrictEqual(empty.channels, []);

    const before = Date.now();
    const { res, json } = await setServer(alice, {
      muted: true,
      muteDurationSeconds: 3600,
      level: "mentions",
      suppressEveryone: true,
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.setting.muted, true);
    assert.strictEqual(json.setting.level, "mentions");
    assert.strictEqual(json.setting.suppressEveryone, true);
    assert.strictEqual(json.setting.suppressRoles, false);
    // the end is worked out on the server
    const until = Date.parse(json.setting.mutedUntil);
    assert.ok(until >= before + 3600_000 && until <= Date.now() + 3600_000);

    const { json: listed } = await apiFetch(baseUrl, "/notifications", { token: alice.token });
    assert.deepStrictEqual(listed.servers, [json.setting]);

    await setServer(alice, { muted: false, level: "all", suppressEveryone: false });
    const { json: cleared } = await apiFetch(baseUrl, "/notifications", { token: alice.token });
    assert.deepStrictEqual(cleared.servers, []);
    assert.strictEqual(await database.UserNotificationSetting.count(), 0);
  });

  it("mutes until turned off when no duration is given", async () => {
    const { json } = await setServer(alice, { muted: true });
    assert.strictEqual(json.setting.muted, true);
    assert.strictEqual(json.setting.mutedUntil, null);
  });

  it("reads a mute that has run out as off", async () => {
    await setServer(alice, { muted: true, muteDurationSeconds: 60 });
    await database.UserNotificationSetting.update(
      { mutedUntil: new Date(Date.now() - 1000) },
      { where: { userId: alice.id } },
    );

    const { json } = await apiFetch(baseUrl, "/notifications", { token: alice.token });
    assert.deepStrictEqual(json.servers, []);
  });

  it("refuses bad input without storing anything, and servers the user is not in", async () => {
    const refusals = [
      { level: "loud" },
      { muted: "yes" },
      { muteDurationSeconds: 60 },
      { muted: true, muteDurationSeconds: -5 },
      { muted: true, muteDurationSeconds: 1.5 },
      { suppressRoles: 1 },
      {},
    ];
    for (const body of refusals) {
      const { res } = await setServer(alice, body);
      assert.strictEqual(res.status, 400, JSON.stringify(body));
    }
    assert.strictEqual(await database.UserNotificationSetting.count(), 0);

    const outsider = await createTestUser("notify-outsider@test.com");
    const { res } = await setServer(outsider, { muted: true });
    assert.strictEqual(res.status, 404);
  });

  it("sets a channel's own mute and level, and treats a hidden channel as missing", async () => {
    const { res, json } = await setChannel(alice, generalId, { muted: true, level: "nothing" });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(json.setting, {
      channelId: generalId,
      serverId,
      muted: true,
      mutedUntil: null,
      level: "nothing",
    });

    // null goes back to the server's level
    const { json: reset } = await setChannel(alice, generalId, { muted: false, level: null });
    assert.strictEqual(reset.setting.level, null);
    const { json: listed } = await apiFetch(baseUrl, "/notifications", { token: alice.token });
    assert.deepStrictEqual(listed.channels, []);

    const { json: secret } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "secret", type: "SERVER_TEXT", isPrivate: true, accessRoleIds: [] },
    });
    const { res: hidden } = await setChannel(alice, secret.channel.id, { muted: true });
    assert.strictEqual(hidden.status, 404);
  });

  it("forgets a member's settings when they leave", async () => {
    await setServer(alice, { muted: true });
    await setChannel(alice, generalId, { level: "mentions" });

    const { res } = await apiFetch(baseUrl, `/server/${serverId}/leave`, { method: "DELETE", token: alice.token });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(await database.UserNotificationSetting.count({ where: { userId: alice.id } }), 0);
  });

  it("forgets everyone's settings for a deleted channel", async () => {
    await setChannel(alice, otherId, { muted: true });
    await setChannel(owner, otherId, { muted: true });

    const { res } = await apiFetch(baseUrl, `/channel/server/${serverId}/${otherId}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(await database.UserNotificationSetting.count({ where: { channelId: otherId } }), 0);
  });

  describe("unread counts", () => {
    it("keeps a muted channel's own count but leaves it out of its server's badge", async () => {
      await send(owner, generalId, "one");
      await send(owner, otherId, "two");
      await send(owner, otherId, "three");

      await setChannel(alice, otherId, { muted: true });
      const json = await counts(alice);
      assert.strictEqual(json.unreadCounts[otherId], 2);
      assert.strictEqual(json.unreadCounts[generalId], 1);
      assert.strictEqual(json.serverUnreadCounts[serverId], 1);
    });

    it("leaves a muted server's unread and mentions out of its badges", async () => {
      await send(owner, generalId, "chatter");
      await send(owner, generalId, `hey <@user:${alice.id}>`);

      await setServer(alice, { muted: true });
      const json = await counts(alice);
      assert.strictEqual(json.unreadCounts[generalId], 2);
      assert.strictEqual(json.serverUnreadCounts[serverId], 0);
      assert.strictEqual(json.mentionCounts[generalId], 0);
      assert.strictEqual(json.serverMentionCounts[serverId], 0);
    });

    for (const scope of ["server", "channel"] as const) {
      for (const change of [{ muted: true }, { level: "nothing" }]) {
        it(`suppresses every mention badge with ${scope} ${JSON.stringify(change)}`, async () => {
          await send(owner, generalId, `<@user:${alice.id}> hello`);
          await send(owner, generalId, "@everyone hello");
          await send(owner, generalId, "@channel hello");
          await send(owner, generalId, `<@role:${roles.member.id}> hello`);
          assert.strictEqual((await counts(alice)).mentionCounts[generalId], 4);
          if (scope === "server") {
            await setChannel(alice, generalId, { level: "all" });
            await setServer(alice, change);
          } else {
            await setChannel(alice, generalId, change);
          }
          const summary = await counts(alice);
          assert.strictEqual(summary.mentionCounts[generalId], 0);
          assert.strictEqual(summary.serverMentionCounts[serverId], 0);
          const { json: state } = await apiFetch(baseUrl, `/read/${generalId}`, { token: alice.token });
          assert.strictEqual(state.channelRead.mentionCount, 0);
          assert.strictEqual(state.channelRead.unreadCount, 4);
        });
      }
    }

    it("counts a mute again once it runs out", async () => {
      await send(owner, generalId, "chatter");
      await setServer(alice, { muted: true, muteDurationSeconds: 60 });
      assert.strictEqual((await counts(alice)).serverUnreadCounts[serverId], 0);

      await database.UserNotificationSetting.update(
        { mutedUntil: new Date(Date.now() - 1000) },
        { where: { userId: alice.id } },
      );
      assert.strictEqual((await counts(alice)).serverUnreadCounts[serverId], 1);
    });

    it("stops counting suppressed @everyone and @role mentions, but never being named", async () => {
      // the owner may use both broadcast and role mentions
      await send(owner, generalId, "@everyone standup");
      await send(owner, generalId, `<@role:${roles.member.id}> please read`);
      await send(owner, generalId, `<@user:${alice.id}> and @everyone`);

      assert.strictEqual((await counts(alice)).mentionCounts[generalId], 3);

      await setServer(alice, { suppressEveryone: true });
      assert.strictEqual((await counts(alice)).mentionCounts[generalId], 2);

      await setServer(alice, { suppressRoles: true });
      const json = await counts(alice);
      assert.strictEqual(json.mentionCounts[generalId], 1);
      assert.strictEqual(json.serverMentionCounts[serverId], 1);
      // still unread, just not mentions
      assert.strictEqual(json.unreadCounts[generalId], 3);

      // the single-channel read state agrees with the roll-up
      const { json: state } = await apiFetch(baseUrl, `/read/${generalId}`, { token: alice.token });
      assert.strictEqual(state.channelRead.mentionCount, 1);
      assert.strictEqual(state.channelRead.unreadCount, 3);
    });

    it("records why each person is mentioned", async () => {
      const { json } = await send(owner, generalId, `<@user:${alice.id}> <@role:${roles.member.id}> @channel`);
      const message = json.message;
      assert.deepStrictEqual(message.mentionDirectUserIds, [alice.id]);
      assert.deepStrictEqual(message.mentionRoleUserIds, [alice.id]);
      assert.strictEqual(message.mentionEveryone, true);
      assert.deepStrictEqual(
        message.mentionUserIds,
        [owner.id, alice.id].sort((a, b) => a - b),
      );
      // sent live, so the client knows whose settings apply
      assert.strictEqual(message.serverId, serverId);

      const { json: plain } = await send(owner, generalId, "nobody in particular");
      assert.strictEqual(plain.message.mentionUserIds, null);
      assert.strictEqual(plain.message.mentionDirectUserIds, null);
      assert.strictEqual(plain.message.mentionEveryone, false);
    });

    it("counts older messages without reasons as naming everyone in their audience", async () => {
      await send(owner, generalId, "@everyone old news");
      await database.Message.update(
        { mentionDirectUserIds: null, mentionRoleUserIds: null, mentionEveryone: false },
        { where: { channelId: generalId } },
      );

      await setServer(alice, { suppressEveryone: true, suppressRoles: true });
      assert.strictEqual((await counts(alice)).mentionCounts[generalId], 1);
    });
  });
});
