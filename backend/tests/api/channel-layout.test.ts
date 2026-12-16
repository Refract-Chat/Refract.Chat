import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;

let owner: TestUser;
let alice: TestUser;

let serverId: number;
let firstCategoryId: number;
let secondCategoryId: number;
let looseChannelId: number;
let roles: Record<string, { id: number; position: number }>;

const layout = (body: Record<string, unknown>, token = owner.token) =>
  apiFetch(baseUrl, `/channel/server/${serverId}/layout`, { method: "PUT", token, body });

const listLayout = async (user: TestUser) => {
  const { res, json } = await apiFetch(baseUrl, `/channel/server/${serverId}`, { token: user.token });
  assert.strictEqual(res.status, 200);
  return json as { channels: any[]; categories: any[] };
};

const createCategory = async (name: string) => {
  const { json } = await apiFetch(baseUrl, `/channel/server/${serverId}/categories`, {
    method: "POST",
    token: owner.token,
    body: { name },
  });
  return json.category.id as number;
};

const createChannel = async (body: Record<string, unknown>) => {
  const { res, json } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
    method: "POST",
    token: owner.token,
    body: { type: "SERVER_TEXT", ...body },
  });
  assert.strictEqual(res.status, 200, JSON.stringify(json));
  return json.channel.id as number;
};

describe("saving the sidebar layout", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser("layout-owner@test.com");
    alice = await createTestUser("layout-alice@test.com");

    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "layout server" },
    });
    serverId = serverJson.server.id;
    firstCategoryId = serverJson.category.id;

    await joinServer(baseUrl, serverId, owner.token, alice.token);

    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: owner.token });
    roles = Object.fromEntries(rolesJson.roles.map((role: any) => [role.systemKey ?? role.name, role]));

    secondCategoryId = await createCategory("second");
    // what the server settings page makes: a channel in no category
    looseChannelId = await createChannel({ name: "loose" });
  });

  after(() => {
    httpServer.close();
  });

  it("a channel dragged into a category is still there after a reload", async () => {
    const { res, json } = await layout({
      channels: [{ id: looseChannelId, categoryId: secondCategoryId, position: 0 }],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(json));

    const { channels } = await listLayout(owner);
    const moved = channels.find((channel) => channel.id === looseChannelId);
    assert.strictEqual(moved.categoryId, secondCategoryId);
    assert.strictEqual(moved.position, 0);
  });

  it("categories keep the order they were dragged into", async () => {
    const { res } = await layout({
      categories: [
        { id: secondCategoryId, position: 0 },
        { id: firstCategoryId, position: 1 },
      ],
    });
    assert.strictEqual(res.status, 200);

    const { categories } = await listLayout(owner);
    assert.deepStrictEqual(
      categories.map((category) => category.id),
      [secondCategoryId, firstCategoryId],
    );
  });

  it("needs permission to edit channels", async () => {
    const { res } = await layout(
      { channels: [{ id: looseChannelId, categoryId: secondCategoryId, position: 0 }] },
      alice.token,
    );
    assert.strictEqual(res.status, 403);
  });

  it("refuses a channel the caller cannot see, as if it did not exist", async () => {
    // alice may arrange channels, but is not on the staff channel's list
    const { json: roleJson } = await apiFetch(baseUrl, `/role/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "arranger", permissions: { update_channels: true } },
    });
    await apiFetch(baseUrl, `/role/${serverId}/member/${alice.guid}`, {
      method: "PUT",
      token: owner.token,
      body: { roleIds: [roles.member.id, roleJson.role.id] },
    });
    const staffId = await createChannel({ name: "staff", isPrivate: true, accessRoleIds: [roles.moderator.id] });

    const hidden = await layout({ channels: [{ id: staffId, categoryId: null, position: 0 }] }, alice.token);
    assert.strictEqual(hidden.res.status, 404);
    assert.strictEqual(hidden.json.error?.code, "channel_not_found");

    const visible = await layout(
      { channels: [{ id: looseChannelId, categoryId: secondCategoryId, position: 0 }] },
      alice.token,
    );
    assert.strictEqual(visible.res.status, 200);
  });

  it("refuses channels and categories from another server", async () => {
    const { json: otherJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "other server" },
    });

    const channel = await layout({ channels: [{ id: otherJson.channels.text.id, categoryId: null, position: 0 }] });
    assert.strictEqual(channel.res.status, 404);

    const category = await layout({
      channels: [{ id: looseChannelId, categoryId: otherJson.category.id, position: 0 }],
    });
    assert.strictEqual(category.res.status, 404);
    assert.strictEqual(category.json.error?.code, "category_not_found");
  });

  it("rejects a malformed layout", async () => {
    const { res } = await layout({ channels: [{ id: looseChannelId, position: -1, categoryId: null }] });
    assert.strictEqual(res.status, 400);
  });

  it("lists an empty category, but not one holding only channels hidden from you", async () => {
    const emptyId = await createCategory("empty");
    const secretId = await createCategory("secret");
    await createChannel({ name: "vault", categoryId: secretId, isPrivate: true, accessRoleIds: [roles.moderator.id] });

    const aliceSees = (await listLayout(alice)).categories.map((category) => category.id);
    assert.ok(aliceSees.includes(emptyId), "an empty category is somewhere to put a channel");
    assert.ok(!aliceSees.includes(secretId), "a category of hidden channels stays hidden, name and all");

    const ownerSees = (await listLayout(owner)).categories.map((category) => category.id);
    assert.ok(ownerSees.includes(secretId));
  });
});
