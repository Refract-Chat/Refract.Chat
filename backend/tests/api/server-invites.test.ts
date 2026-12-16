import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { createTestServer, createTestUser, apiFetch, befriend, joinServer } from "../helpers";
import { TINY_PNG_DATA_URL } from "../images";
import FederationMessages from "../../src/federation/messages";
import database from "../../models";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;

let owner: TestUser;
let alice: TestUser;
let bob: TestUser;
let stranger: TestUser;

let serverId: number;
let generalId: number;
let roles: Record<string, { id: number; position: number }>;

/** timestamps are kept to the millisecond; keep steps from sharing one */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

const sendInvite = async (from: TestUser, to: { guid: string }) => {
  const result = await apiFetch(baseUrl, `/server/${serverId}/invites`, {
    method: "POST",
    token: from.token,
    body: { userGuid: to.guid },
  });
  await tick();
  return result;
};

const answer = async (user: TestUser, inviteId: number, choice: "accept" | "decline") => {
  const result = await apiFetch(baseUrl, `/server/invites/${inviteId}/${choice}`, {
    method: "POST",
    token: user.token,
    body: {},
  });
  await tick();
  return result;
};

const joinByLink = (user: TestUser) => joinServer(baseUrl, serverId, owner.token, user.token);

const conversation = async (user: TestUser, channelId: number) => {
  const { res, json } = await apiFetch(baseUrl, `/message/channel/${channelId}`, { token: user.token });
  assert.strictEqual(res.status, 200, JSON.stringify(json));
  return json.items as any[];
};

const isMember = async (user: TestUser) => {
  const { json } = await apiFetch(baseUrl, "/server/list", { token: user.token });
  return (json.servers as any[]).some((server) => server.id === serverId);
};

describe("server invites sent as messages", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser("invites-owner@test.com");
    alice = await createTestUser("invites-alice@test.com");
    bob = await createTestUser("invites-bob@test.com");
    stranger = await createTestUser("invites-stranger@test.com");

    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "invite server" },
    });
    serverId = serverJson.server.id;
    generalId = serverJson.channels.text.id;

    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${serverId}`, { token: owner.token });
    roles = Object.fromEntries(rolesJson.roles.map((role: any) => [role.systemKey ?? role.name, role]));

    await befriend(owner.id, alice.id);
    await befriend(owner.id, bob.id);
  });

  after(() => {
    httpServer.close();
  });

  it("sends a friend a direct message carrying the invite, and does not add them yet", async () => {
    const { res, json } = await sendInvite(owner, alice);
    assert.strictEqual(res.status, 200, JSON.stringify(json));

    const { message } = json;
    assert.match(message.content, /invite server/);
    assert.strictEqual(message.invite.status, "pending");
    assert.strictEqual(message.invite.serverId, serverId);
    assert.strictEqual(message.invite.serverName, "invite server");
    assert.strictEqual(message.invite.inviterId, owner.id);
    assert.strictEqual(message.invite.inviteeId, alice.id);
    assert.ok(Number.isInteger(message.invite.id));

    assert.strictEqual(await isMember(alice), false);

    // it sits in their conversation, card and all
    const items = await conversation(alice, message.channelId);
    assert.strictEqual(items.find((item) => item.id === message.id)?.invite?.status, "pending");
  });

  it("shows the server's banner on the card, as the server has it now", async () => {
    const { json: sent } = await sendInvite(owner, alice);
    assert.strictEqual(sent.message.invite.serverBanner, null);

    const { json: upload } = await apiFetch(baseUrl, "/media/pending", {
      method: "POST",
      token: owner.token,
      body: { mediaType: "server_banner", file: TINY_PNG_DATA_URL, filename: "banner.png" },
    });
    const saved = await apiFetch(baseUrl, `/server/${serverId}`, {
      method: "PATCH",
      token: owner.token,
      body: { banner: upload.media.id },
    });
    assert.strictEqual(saved.res.status, 200, JSON.stringify(saved.json));

    // a card sent before the banner was set shows it too, on both sides
    for (const user of [alice, owner]) {
      const card = (await conversation(user, sent.message.channelId)).find((item) => item.id === sent.message.id);
      assert.strictEqual(card?.invite?.serverBanner?.url, upload.media.url);
    }
    const { json: later } = await sendInvite(owner, bob);
    assert.strictEqual(later.message.invite.serverBanner.url, upload.media.url);
  });

  it("accepting joins the server, and both people's card says so", async () => {
    const { json } = await sendInvite(owner, alice);
    const { id: inviteId } = json.message.invite;

    await apiFetch(baseUrl, `/message/channel/${generalId}`, {
      method: "POST",
      token: owner.token,
      body: { content: "said before alice accepted" },
    });
    await tick();

    const accepted = await answer(alice, inviteId, "accept");
    assert.strictEqual(accepted.res.status, 200, JSON.stringify(accepted.json));
    assert.strictEqual(accepted.json.serverId, serverId);
    assert.strictEqual(accepted.json.invite.status, "accepted");
    assert.strictEqual(accepted.json.invite.id, null);
    assert.strictEqual(accepted.json.invite.inviteeId, alice.id);

    assert.strictEqual(await isMember(alice), true);

    const items = await conversation(owner, json.message.channelId);
    assert.strictEqual(items.find((item) => item.id === json.message.id)?.invite?.status, "accepted");

    // their unread count starts when they accepted
    const { json: unread } = await apiFetch(baseUrl, "/read", { token: alice.token });
    assert.strictEqual(unread.serverUnreadCounts[serverId], 0);
  });

  it("declining closes the invite and leaves them out", async () => {
    const { json } = await sendInvite(owner, alice);
    const { id: inviteId } = json.message.invite;

    const declined = await answer(alice, inviteId, "decline");
    assert.strictEqual(declined.res.status, 200, JSON.stringify(declined.json));
    assert.strictEqual(declined.json.invite.status, "declined");
    assert.strictEqual(await isMember(alice), false);

    // its recorded decision cannot later become an acceptance
    const late = await answer(alice, inviteId, "accept");
    assert.strictEqual(late.res.status, 404);
    assert.strictEqual(late.json.error?.code, "invite_not_found");

    // and a fresh one can be sent
    assert.strictEqual((await sendInvite(owner, alice)).res.status, 200);
  });

  it("only the person invited can answer it", async () => {
    const { json } = await sendInvite(owner, alice);
    const { id: inviteId } = json.message.invite;

    assert.strictEqual((await answer(bob, inviteId, "accept")).res.status, 404);
    assert.strictEqual((await answer(owner, inviteId, "decline")).res.status, 404);
    assert.strictEqual(await isMember(bob), false);
  });

  it("only friends can be invited", async () => {
    const { res, json } = await sendInvite(owner, stranger);
    assert.strictEqual(res.status, 403);
    assert.strictEqual(json.error?.code, "can_only_invite_friends");
  });

  it("refuses a second invite to the same server, and one for someone already in it", async () => {
    assert.strictEqual((await sendInvite(owner, alice)).res.status, 200);

    const again = await sendInvite(owner, alice);
    assert.strictEqual(again.res.status, 409);
    assert.strictEqual(again.json.error?.code, "invite_already_sent");

    await joinByLink(bob);
    const member = await sendInvite(owner, bob);
    assert.strictEqual(member.res.status, 409);
    assert.strictEqual(member.json.error?.code, "already_member");
  });

  it("simultaneous sends create exactly one actionable invitation", async () => {
    const results = await Promise.all([sendInvite(owner, alice), sendInvite(owner, alice)]);
    assert.deepStrictEqual(results.map(({ res }) => res.status).sort(), [200, 409]);
    const sent = results.find(({ res }) => res.status === 200)!;
    const items = await conversation(alice, sent.json.message.channelId);
    assert.strictEqual(items.filter((item) => item.invite?.status === "pending").length, 1);
  });

  it("upgrades a pending legacy invitation for federation without changing its local answer ID", async () => {
    const { json } = await sendInvite(owner, alice);
    const inviteId = json.message.invite.id;
    await database.ServerInvite.update({ guid: null }, { where: { id: inviteId } });
    await database.Message.update({ inviteData: null }, { where: { id: json.message.id } });
    const first = await FederationMessages.describe(json.message.id);
    const reread = await FederationMessages.describe(json.message.id);
    assert.ok(first?.message.invite?.guid.startsWith("invite:"));
    assert.strictEqual(first?.message.invite?.guid, reread?.message.invite?.guid);
    const items = await conversation(alice, json.message.channelId);
    assert.strictEqual(items.find((item) => item.id === json.message.id)?.invite?.id, inviteId);
    assert.strictEqual((await answer(alice, inviteId, "accept")).res.status, 200);
  });

  it("lists a server with an unanswered invite apart in the invite menu", async () => {
    await sendInvite(owner, alice);

    const { json } = await apiFetch(baseUrl, `/server/invitable/${alice.guid}`, { token: owner.token });
    assert.deepStrictEqual(json.serverIds, []);
    assert.deepStrictEqual(json.pendingServerIds, [serverId]);
  });

  it("an invite from someone who can no longer invite is void, and says so", async () => {
    // alice may invite as a moderator, and invites her friend bob
    await joinByLink(alice);
    await apiFetch(baseUrl, `/role/${serverId}/member/${alice.guid}`, {
      method: "PUT",
      token: owner.token,
      body: { roleIds: [roles.moderator.id] },
    });
    await befriend(alice.id, bob.id);

    const { res, json } = await sendInvite(alice, bob);
    assert.strictEqual(res.status, 200, JSON.stringify(json));

    // then she is made an ordinary member again
    await apiFetch(baseUrl, `/role/${serverId}/member/${alice.guid}`, {
      method: "PUT",
      token: owner.token,
      body: { roleIds: [roles.member.id] },
    });

    const accepted = await answer(bob, json.message.invite.id, "accept");
    assert.strictEqual(accepted.res.status, 410);
    assert.strictEqual(accepted.json.error?.code, "invite_no_longer_valid");
    assert.strictEqual(await isMember(bob), false);

    const items = await conversation(bob, json.message.channelId);
    assert.strictEqual(items.find((item) => item.id === json.message.id)?.invite?.status, "cancelled");
  });

  it("deleting the invite message withdraws the invite", async () => {
    const { json } = await sendInvite(owner, alice);
    const { res } = await apiFetch(baseUrl, `/message/channel/${json.message.channelId}/${json.message.id}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.strictEqual(res.status, 200);

    assert.strictEqual((await answer(alice, json.message.invite.id, "accept")).res.status, 404);
    assert.strictEqual(await isMember(alice), false);
  });

  it("an invite message cannot be edited", async () => {
    const { json } = await sendInvite(owner, alice);
    const { res } = await apiFetch(baseUrl, `/message/channel/${json.message.channelId}/${json.message.id}`, {
      method: "PATCH",
      token: owner.token,
      body: { content: "Invited you to join somewhere else" },
    });
    assert.strictEqual(res.status, 403);
  });

  it("there is no adding someone outright: anyone who isn't a friend joins with a link", async () => {
    const { res } = await apiFetch(baseUrl, `/server/${serverId}/invite`, {
      method: "POST",
      token: owner.token,
      body: { userGuid: alice.guid },
    });
    assert.strictEqual(res.status, 404);
    assert.strictEqual(await isMember(alice), false);
    assert.strictEqual((await joinByLink(alice)).res.status, 200);
    assert.strictEqual(await isMember(alice), true);
  });
});
