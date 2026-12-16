import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import { FriendshipStatus, SocketEventType } from "@refract-chat/sdk";
import database from "../../models";
import FederationEvents from "../../src/federation/events";
import FederationShadows, { describeUser } from "../../src/federation/shadows";
import { describePresence } from "../../src/federation/presenceSource";
import { applyFederatedPresence } from "../../src/federation/presenceState";
import ChannelService from "../../src/services/channel";
import FriendshipService from "../../src/services/friendship";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import SocketService from "../../src/services/socket";
import UserService from "../../src/services/user";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { captureFederation, enableFederation, FakeInstance, resetFederationStubs } from "./fixtures";

describe("federation: friends-only presence", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let remote: FakeInstance;
  let alice: Awaited<ReturnType<typeof createTestUser>>;
  let carol: Awaited<ReturnType<typeof createTestUser>>;
  let bob: ReturnType<FakeInstance["user"]>;
  let bobId: number;
  let channel: any;

  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });
  beforeEach(async () => {
    SocketService.setIO(env.io);
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser("presence-private-alice@test.example");
    carol = await createTestUser("presence-private-carol@test.example");
    bob = remote.user("bob");
    bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
    captureFederation();
    channel = await ChannelService.createPrivateChannel([alice.id, carol.id, bobId]);
  });
  afterEach(() => {
    SocketService.setIO(env.io);
    resetFederationStubs();
  });

  const presence = () => ({
    userGuid: bob.guid,
    activeStatus: "online" as const,
    mobilePlatform: "android" as const,
    statusMessage: "Private status",
    statusEmoji: ":)",
    masks: [],
  });

  async function befriend() {
    return database.Friendship.create({
      initiatorId: alice.id,
      recipientId: bobId,
      status: FriendshipStatus.ACCEPTED,
    });
  }

  function recordSockets() {
    const emitted: { rooms: string[]; event: string; data: any }[] = [];
    SocketService.setIO({
      to: (rooms: string | string[]) => ({
        emit: (event: string, data: any) => {
          emitted.push({ rooms: Array.isArray(rooms) ? rooms : [rooms], event, data });
        },
      }),
    } as any);
    return emitted;
  }

  it("shared servers and conversations never authorize remote status, while local members keep presence", async () => {
    const { server } = await ServerService.create({ name: "shared", createdBy: alice.id });
    await ServerMemberService.addMember(server.id, bobId);
    await ServerMemberService.addMember(server.id, carol.id);
    assert.equal(await UserService.canViewUserStatus(alice.id, bobId), false);
    assert.equal(await UserService.canViewUserStatus(bobId, alice.id), false);
    assert.equal(await UserService.canViewUserStatus(alice.id, carol.id), true);
    assert.equal(await applyFederatedPresence(remote.row, presence(), new Date().toISOString()), false);
    const aliceGuid = (await database.User.findByPk(alice.id)).guid;
    assert.equal(
      (
        await remote.send(env.socketUrl, "GET", `/users/${encodeURIComponent(aliceGuid)}/presence`, undefined, {
          actor: bob.guid,
        })
      ).res.status,
      403,
    );
    const { delivered } = captureFederation();
    await FederationEvents.presenceChanged(alice.id);
    assert.equal(delivered.length, 0, "shared membership does not publish presence");
  });

  it("hides cached remote status in nested HTTP and socket member payloads from nonfriends", async () => {
    await befriend();
    await database.User.update(presence(), { where: { id: bobId } });
    const full = await UserService.getUserWithStandardFields(bobId);
    const memberResponse = await apiFetch(env.baseUrl, `/channel/${channel.id}/members`, { token: carol.token });
    assert.equal(memberResponse.res.status, 200);
    const remoteMember = memberResponse.json.members.find((member: any) => member.id === bobId);
    assert.equal(remoteMember.activeStatus, "offline");
    assert.equal(remoteMember.mobilePlatform, null);
    assert.equal(remoteMember.statusMessage, null);
    assert.equal(remoteMember.statusEmoji, null);
    const emitted = recordSockets();
    await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_PRIVATE_CREATED, {
      members: [{ user: full }],
    });
    const forUser = (id: number) =>
      emitted.find((event) => event.rooms.includes(SocketService.userRoom(id)))!.data.members[0].user;
    assert.equal(forUser(alice.id).activeStatus, "online");
    assert.equal(forUser(alice.id).mobilePlatform, "android");
    assert.equal(forUser(carol.id).activeStatus, "offline");
    assert.equal(forUser(carol.id).statusMessage, null);
    emitted.length = 0;
    await SocketService.emitToLiveStatusSubscribers(
      bobId,
      SocketEventType.USER_STATUS,
      UserService.extractStatusUpdate(bobId, full),
    );
    assert.ok(emitted.some((event) => event.rooms.includes(SocketService.userRoom(alice.id))));
    assert.ok(!emitted.some((event) => event.rooms.includes(SocketService.userRoom(carol.id))));
  });

  it("only publishes to friends' instances and public user replication never carries a status message", async () => {
    await befriend();
    await database.User.update(
      { activeStatus: "online", statusMessage: "Private", statusEmoji: ":)" },
      { where: { id: alice.id } },
    );
    const user = await database.User.findByPk(alice.id);
    assert.equal((await describeUser(user)).statusMessage, null);
    const described = await describePresence(alice.id, [remote.domain, "stranger.example"]);
    assert.deepEqual([...described!.presences.keys()], [remote.domain]);
    assert.equal(described!.presences.get(remote.domain)!.statusMessage, "Private");
    await FederationShadows.upsertUser(remote.row, {
      ...bob,
      statusMessage: "Leaked through profile",
      updatedAt: new Date().toISOString(),
    });
    assert.equal((await database.User.findByPk(bobId)).statusMessage, null);
  });

  it("unfriending clears connected viewers immediately and delayed packets cannot restore access", async () => {
    const friendship = await befriend();
    await applyFederatedPresence(remote.row, presence(), new Date().toISOString());
    const emitted = recordSockets();
    await FriendshipService.removeFriendship(friendship.id, alice.id);
    const cleared = emitted.find(
      (event) => event.event === SocketEventType.USER_STATUS && event.rooms.includes(SocketService.userRoom(alice.id)),
    );
    assert.equal(cleared?.data.activeStatus, "offline");
    assert.equal(cleared?.data.mobilePlatform, null);
    assert.equal(cleared?.data.statusMessage, null);
    assert.equal(
      await applyFederatedPresence(remote.row, presence(), new Date(Date.now() + 1000).toISOString()),
      false,
    );
    assert.equal(await UserService.canViewUserStatus(alice.id, bobId), false);
    const described = await describePresence(alice.id, [remote.domain]);
    assert.equal(described!.presences.size, 0);
  });

  it("pending and blocked relationships cannot authorize remote presence", async () => {
    const friendship = await database.Friendship.create({
      initiatorId: alice.id,
      recipientId: bobId,
      status: FriendshipStatus.PENDING,
    });
    for (const status of [FriendshipStatus.PENDING, FriendshipStatus.BLOCKED]) {
      await friendship.update({ status });
      assert.equal(await UserService.canViewUserStatus(alice.id, bobId), false);
      assert.equal((await describePresence(alice.id, [remote.domain]))!.presences.size, 0);
      assert.equal(await applyFederatedPresence(remote.row, presence(), new Date().toISOString()), false);
    }
  });

  it("refreshes HTTP privacy masks after accepting or blocking a remote friend", async () => {
    const friendship = await database.Friendship.create({
      initiatorId: bobId,
      recipientId: alice.id,
      status: FriendshipStatus.PENDING,
    });
    await database.User.update(presence(), { where: { id: bobId } });
    const accepted = await apiFetch(env.baseUrl, `/friends/${friendship.id}/accept`, {
      token: alice.token,
      method: "PATCH",
    });
    assert.equal(accepted.res.status, 200);
    assert.equal(accepted.json.friendship.user.activeStatus, "online");
    assert.equal(accepted.json.friendship.user.mobilePlatform, "android");
    assert.equal(accepted.json.friendship.user.statusMessage, "Private status");
    const blocked = await apiFetch(env.baseUrl, "/friends/block", {
      token: alice.token,
      method: "POST",
      body: { blockedGuid: bob.guid },
    });
    assert.equal(blocked.res.status, 200);
    assert.equal(blocked.json.friendship.user.activeStatus, "offline");
    assert.equal(blocked.json.friendship.user.mobilePlatform, null);
    assert.equal(blocked.json.friendship.user.statusMessage, null);
    assert.equal(blocked.json.friendship.user.statusEmoji, null);
  });
});
