import assert from "node:assert/strict";
import http from "node:http";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";

import database from "../../models";
import FederationClient, { FederationRequestError } from "../../src/federation/client";
import FederationShadows from "../../src/federation/shadows";
import ProfileService from "../../src/services/profile";
import { generateGuid } from "../../src/lib/utils";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { enableFederation, FakeInstance, LOCAL, resetFederationStubs } from "../federation/fixtures";

describe("profile search visibility", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let origin: string;
  let owner: Awaited<ReturnType<typeof createTestUser>>;
  let viewer: Awaited<ReturnType<typeof createTestUser>>;
  const patch = (body: unknown) => apiFetch(baseUrl, "/user", { method: "PATCH", token: owner.token, body });
  const search = async (query: string, token = viewer.token) => {
    const result = await apiFetch(baseUrl, `/user/search?q=${encodeURIComponent(query)}`, { token });
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    return result.json.users as any[];
  };
  const shareServer = async (first: number, second: number) => {
    const server = await database.Server.create({ guid: generateGuid("server"), name: "Shared", createdBy: first });
    await database.ServerMember.bulkCreate([
      { serverId: server.id, userId: first },
      { serverId: server.id, userId: second },
    ]);
    return server;
  };

  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });
  after(() => {
    httpServer.close();
  });
  beforeEach(async () => {
    owner = await createTestUser("discover-owner@test.com");
    viewer = await createTestUser("discover-viewer@test.com");
  });
  afterEach(resetFederationStubs);

  it("defaults to shared servers and keeps the preference private", async () => {
    assert.equal(
      (await apiFetch(baseUrl, "/user", { token: owner.token })).json.user.searchVisibility,
      "mutual_servers",
    );
    assert.deepEqual(await search(owner.username), []);
    await shareServer(owner.id, viewer.id);
    assert.equal((await search(owner.username))[0].id, owner.id);
    const updated = await patch({ searchVisibility: "everyone" });
    assert.equal(updated.res.status, 200);
    assert.equal(updated.json.user.searchVisibility, "everyone");
    assert.equal((await apiFetch(baseUrl, "/user", { token: owner.token })).json.user.searchVisibility, "everyone");
    const publicUser = await apiFetch(baseUrl, `/user/${owner.guid}/profile`, { token: viewer.token });
    assert.equal(publicUser.json.profile.user.searchVisibility, undefined);
    await ProfileService.reset(owner.id);
    assert.equal((await database.User.findByPk(owner.id)).searchVisibility, "everyone");
  });

  it("rejects invalid choices atomically", async () => {
    for (const searchVisibility of [null, "friends", "EVERYONE", 1, true, [], {}]) {
      const result = await patch({ searchVisibility, displayName: "Should not save" });
      assert.equal(result.res.status, 400, JSON.stringify(searchVisibility));
      const user = await database.User.findByPk(owner.id);
      assert.equal(user.searchVisibility, "mutual_servers");
      assert.equal(user.displayName, null);
    }
  });

  it("requires a shared server, not friendship or a shared direct message", async () => {
    await patch({ searchVisibility: "mutual_servers" });
    assert.deepEqual(await search(owner.username), []);
    await database.Friendship.create({ initiatorId: viewer.id, recipientId: owner.id, status: "ACCEPTED" });
    const channel = await database.Channel.create({
      guid: generateGuid("channel"),
      type: "PRIVATE",
      createdBy: owner.id,
    });
    await database.ChannelMember.bulkCreate([
      { channelId: channel.id, userId: owner.id },
      { channelId: channel.id, userId: viewer.id },
    ]);
    assert.deepEqual(await search(owner.username), []);
    const server = await shareServer(owner.id, viewer.id);
    assert.equal((await search(owner.username))[0].id, owner.id);
    await database.ServerMember.destroy({ where: { serverId: server.id, userId: viewer.id } });
    assert.deepEqual(await search(owner.username), []);
  });

  it("hides nobody profiles from every search identifier while preserving existing profile access", async () => {
    await shareServer(owner.id, viewer.id);
    await database.Friendship.create({ initiatorId: viewer.id, recipientId: owner.id, status: "ACCEPTED" });
    await patch({ searchVisibility: "nobody" });
    const row = await database.User.findByPk(owner.id);
    for (const query of [
      owner.username,
      `@${owner.username}`,
      `${owner.username}@${LOCAL}`,
      row.guid,
      String(owner.id),
    ]) {
      assert.ok(!(await search(query)).some((user) => user.id === owner.id), query);
    }
    assert.equal((await apiFetch(baseUrl, `/user/${owner.guid}/profile`, { token: viewer.token })).res.status, 200);
    await patch({ searchVisibility: "everyone" });
    assert.equal((await search(owner.username))[0].id, owner.id);
  });

  it("filters local privacy before the result limit", async () => {
    await database.User.bulkCreate(
      Array.from({ length: 25 }, (_, index) => ({
        guid: generateGuid("user"),
        username: `limit-aaa-${index}`,
        searchVisibility: "nobody",
      })),
    );
    await database.User.bulkCreate(
      Array.from({ length: 20 }, (_, index) => ({
        guid: generateGuid("user"),
        username: `limit-zzz-${index}`,
        searchVisibility: "everyone",
      })),
    );
    const found = await search("limit-");
    assert.equal(found.length, 20);
    assert.ok(found.every((user) => user.username.startsWith("limit-zzz-")));
  });

  it("checks signed federation discovery against the actual actor's shared servers", async () => {
    enableFederation();
    const remote = await new FakeInstance("discover.example").register();
    const bob = remote.user("bob");
    const bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
    const stranger = remote.user("stranger");
    await FederationShadows.upsertUser(remote.row, stranger);
    const row = await database.User.findByPk(owner.id);
    await patch({ searchVisibility: "mutual_servers" });
    const lookup = (key: string, actor?: string) =>
      remote.send(origin, "GET", `/users/${encodeURIComponent(key)}?search=1`, undefined, { actor });
    assert.equal((await lookup(owner.username, bob.guid)).res.status, 404);
    await shareServer(owner.id, bobId);
    assert.equal((await lookup(owner.username, bob.guid)).res.status, 200);
    assert.equal((await lookup(row.guid, bob.guid)).res.status, 200);
    assert.equal((await lookup(owner.username, stranger.guid)).res.status, 404);
    assert.equal((await lookup(owner.username)).res.status, 404);
    await patch({ searchVisibility: "nobody" });
    assert.equal((await lookup(owner.username, bob.guid)).res.status, 404);
    assert.equal((await lookup(row.guid, bob.guid)).res.status, 404);
    assert.equal((await remote.send(origin, "GET", `/users/${owner.username}`)).res.status, 404);
    // Known GUID identity transport still supports existing messages and memberships.
    assert.equal((await remote.send(origin, "GET", `/users/${encodeURIComponent(row.guid)}`)).res.status, 200);
  });

  it("rechecks remote privacy for addresses, GUIDs and cached partial matches", async () => {
    enableFederation();
    const remote = await new FakeInstance("discover.example").register();
    const bob = remote.user("search-bob");
    const bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
    const viewerGuid = (await database.User.findByPk(viewer.id)).guid;
    let visible = true;
    let calls = 0;
    FederationClient.setRequesterForTests(async (domain, method, path, options) => {
      calls++;
      assert.equal(domain, remote.domain);
      assert.equal(method, "GET");
      assert.ok(path.endsWith("?search=1"));
      assert.equal(options.actor, viewerGuid);
      if (!visible) throw new FederationRequestError(domain, 404, "user_not_found", "Not found", false);
      return { user: bob };
    });
    assert.equal((await search(`search-bob@${remote.domain}`))[0].id, bobId);
    visible = false;
    for (const query of [`search-bob@${remote.domain}`, bob.guid, "search-bob"]) {
      assert.ok(!(await search(query)).some((user) => user.id === bobId), query);
    }
    assert.equal(calls, 4);
  });

  it("bounds remote discovery and keeps a full local page when remote copies are hidden", async () => {
    enableFederation();
    const remote = await new FakeInstance("discover.example").register();
    await database.User.bulkCreate(
      Array.from({ length: 25 }, (_, index) => ({
        guid: remote.userGuid(),
        username: `bounded-aaa-${index}@${remote.domain}`,
        instanceId: remote.row.id,
      })),
    );
    await database.User.bulkCreate(
      Array.from({ length: 20 }, (_, index) => ({
        guid: generateGuid("user"),
        username: `bounded-zzz-${index}`,
        searchVisibility: "everyone",
      })),
    );
    let calls = 0;
    FederationClient.setRequesterForTests(async (domain) => {
      calls++;
      throw new FederationRequestError(domain, 404, "user_not_found", "Not found", false);
    });
    const found = await search("bounded-");
    assert.equal(found.length, 20);
    assert.ok(found.every((user) => user.username.startsWith("bounded-zzz-")));
    assert.equal(calls, 20);
  });
});
