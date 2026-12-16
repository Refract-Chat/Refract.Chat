import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, joinServer, befriend } from "../helpers";
import ChannelMemberService from "../../src/services/channelMember";
import searchService from "../../src/lib/search";

let httpServer: http.Server;
let baseUrl: string;

type TestUser = { id: number; guid: string; username: string; token: string };

const createServer = async (owner: TestUser, name: string) => {
  const { json } = await apiFetch(baseUrl, "/server", { method: "POST", token: owner.token, body: { name } });
  const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${json.server.id}`, { token: owner.token });
  return { serverId: json.server.id as number, generalId: channelsJson.channels[0].id as number };
};

const send = async (user: TestUser, channelId: number, content: string) => {
  const { res, json } = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
    method: "POST",
    token: user.token,
    body: { content },
  });
  assert.strictEqual(res.status, 200, JSON.stringify(json));
  return json.message.id as number;
};

const openDirectMessage = async (from: TestUser, to: TestUser) => {
  await befriend(from.id, to.id);
  const { json } = await apiFetch(baseUrl, "/channel/private", {
    method: "POST",
    token: from.token,
    body: { userGuids: [to.guid] },
  });
  return json.channel.id as number;
};

const searchAll = async (user: TestUser, q: string) => {
  await searchService.idle();
  return apiFetch(baseUrl, `/search/messages?q=${encodeURIComponent(q)}`, { token: user.token });
};

describe("global message search", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  let owner: TestUser;
  let alice: TestUser;
  let outsider: TestUser;

  beforeEach(async () => {
    owner = await createTestUser("search-owner@test.com");
    alice = await createTestUser("search-alice@test.com");
    outsider = await createTestUser("search-outsider@test.com");
  });

  it("finds messages across every channel and direct message the user can view, and nowhere else", async () => {
    const { serverId, generalId } = await createServer(owner, "shared server");
    await joinServer(baseUrl, serverId, owner.token, alice.token);

    // a channel only moderators can see; alice is a plain member
    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: owner.token });
    const moderator = rolesJson.roles.find((role: any) => role.systemKey === "moderator");
    const { json: staffJson } = await apiFetch(baseUrl, `/channel/server/${serverId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "staff", type: "SERVER_TEXT", isPrivate: true, accessRoleIds: [moderator.id] },
    });

    const { generalId: elsewhereId } = await createServer(owner, "owner only server");
    const aliceDm = await openDirectMessage(owner, alice);
    const othersDm = await openDirectMessage(owner, outsider);

    const visible = [
      await send(owner, generalId, "launch plan for everyone"),
      await send(owner, aliceDm, "launch details just for alice"),
    ];
    await send(owner, staffJson.channel.id, "launch secrets for staff");
    await send(owner, elsewhereId, "launch in a server alice is not in");
    await send(owner, othersDm, "launch talk with someone else");

    const { res, json } = await searchAll(alice, "launch");
    assert.strictEqual(res.status, 200, JSON.stringify(json));
    assert.deepStrictEqual(json.items.map((item: any) => item.message.id).sort(), [...visible].sort());

    const byId = new Map(json.items.map((item: any) => [item.message.id, item]));
    const inServer: any = byId.get(visible[0]);
    assert.strictEqual(inServer.message.serverId, serverId);
    assert.strictEqual(typeof inServer.channelName, "string");
    const direct: any = byId.get(visible[1]);
    assert.strictEqual(direct.message.serverId, null);
    assert.strictEqual(direct.channelName, null);

    // the owner sees all five
    const { json: ownerJson } = await searchAll(owner, "launch");
    assert.strictEqual(ownerJson.items.length, 5);
  });

  it("leaves out a direct message's history from before the user deleted it", async () => {
    const dm = await openDirectMessage(owner, alice);
    await send(owner, dm, "before the clear");
    await ChannelMemberService.clearHistory(dm, alice.id);
    // createdAt is stored to the millisecond; make sure the next message is after the clear
    await new Promise((resolve) => setTimeout(resolve, 5));
    const after = await send(owner, dm, "after the clear");

    const { json } = await searchAll(alice, "clear");
    assert.deepStrictEqual(
      json.items.map((item: any) => item.message.id),
      [after],
    );

    // only alice deleted it
    const { json: ownerJson } = await searchAll(owner, "clear");
    assert.strictEqual(ownerJson.items.length, 2);
  });

  it("pages through results", async () => {
    const { generalId } = await createServer(owner, "busy server");
    for (let i = 0; i < 5; i++) await send(owner, generalId, `repeat number ${i}`);

    await searchService.idle();
    const page = async (offset: number) =>
      (await apiFetch(baseUrl, `/search/messages?q=repeat&limit=2&offset=${offset}`, { token: owner.token })).json;

    const first = await page(0);
    const last = await page(4);
    assert.strictEqual(first.estimatedTotal, 5);
    assert.deepStrictEqual(
      first.items.map((item: any) => item.message.content),
      ["repeat number 4", "repeat number 3"],
    );
    assert.deepStrictEqual(
      last.items.map((item: any) => item.message.content),
      ["repeat number 0"],
    );
  });

  it("answers search_unavailable when the index cannot be reached", async () => {
    // with no channel at all there is nothing to ask the index
    await createServer(owner, "some server");
    const engine = searchService.engine;
    const search = engine.search;
    engine.search = async () => {
      throw new Error("connection refused");
    };
    try {
      const { res, json } = await searchAll(owner, "anything");
      assert.strictEqual(res.status, 503);
      assert.strictEqual(json.error.code, "search_unavailable");
    } finally {
      engine.search = search;
    }
  });

  it("needs a query and a login", async () => {
    const { res: missing, json: missingJson } = await apiFetch(baseUrl, "/search/messages", { token: owner.token });
    assert.strictEqual(missing.status, 400);
    assert.strictEqual(missingJson.error.code, "search_query_required");

    const { res: long } = await apiFetch(baseUrl, `/search/messages?q=${"a".repeat(201)}`, { token: owner.token });
    assert.strictEqual(long.status, 400);

    const { res: anonymous } = await apiFetch(baseUrl, "/search/messages?q=hello");
    assert.strictEqual(anonymous.status, 401);
  });
});
