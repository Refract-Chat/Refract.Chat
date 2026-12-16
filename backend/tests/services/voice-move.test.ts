import assert from "node:assert/strict";
import { beforeEach, afterEach, describe, it } from "mocha";
import { createTestUser } from "../helpers";
import VoiceMoveService from "../../src/services/voiceMove";
import ServerService from "../../src/services/server";
import ChannelService from "../../src/services/channel";
import ServerMemberService from "../../src/services/serverMember";
import SocketService from "../../src/services/socket";
import PermissionService from "../../src/services/permission";
import LivekitRoomService from "../../src/services/livekitRoom";
import storage from "../../src/redis/redis";
import database from "../../models";
import { SocketEventType, combineChannelPermissions } from "@refract-chat/sdk";

describe("voice member moves", () => {
  let owner: any, peer: any, outsider: any, server: any, source: any, target: any;
  const emit = SocketService.emitToUser;
  const permission = PermissionService.checkUserHasAllChannelPermissions;
  const adminPermission = PermissionService.checkUserHasServerPermission;
  const getClient = LivekitRoomService.getClient;
  let sent: any[];
  beforeEach(async () => {
    owner = await createTestUser("move-owner@test.com");
    peer = await createTestUser("move-peer@test.com");
    outsider = await createTestUser("move-outsider@test.com");
    server = (await ServerService.create({ name: "voice moves", createdBy: owner.id })).server;
    await ServerMemberService.addMember(server.id, peer.id);
    source = await ChannelService.create({
      serverId: server.id,
      name: "source",
      type: "SERVER_VOICE",
      createdBy: owner.id,
    });
    target = await ChannelService.create({
      serverId: server.id,
      name: "target",
      type: "SERVER_VOICE",
      createdBy: owner.id,
    });
    await storage.channelLive.addUserToChannel(
      source.id,
      source.guid,
      { id: peer.id, guid: "peer-guid", username: peer.username, isMuted: true, isDeaf: false, streams: [] },
      server.id,
    );
    sent = [];
    LivekitRoomService.getClient = () => ({ listParticipants: async () => [] }) as any;
    SocketService.emitToUser = async (...args) => {
      sent.push(args);
    };
  });
  afterEach(() => {
    SocketService.emitToUser = emit;
    PermissionService.checkUserHasAllChannelPermissions = permission;
    PermissionService.checkUserHasServerPermission = adminPermission;
    LivekitRoomService.getClient = getClient;
  });
  it("allows the owner and sends a move only to the affected member", async () => {
    await VoiceMoveService.request(owner.id, source.id, target.id, peer.id);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], peer.id);
    assert.equal(sent[0][1], SocketEventType.VOICE_MOVE_REQUESTED);
    assert.equal(sent[0][2].channelId, target.id);
    assert.equal(sent[0][2].temporary, false);
    // Presence stays authoritative: the room's normal leave/join events update it.
    assert.equal((await storage.channelLive.getChannelLive(source.id))!.users[0].id, peer.id);
  });
  it("rejects an ordinary member and an outsider", async () => {
    for (const actor of [peer, outsider])
      await assert.rejects(VoiceMoveService.request(actor.id, source.id, target.id, peer.id), {
        code: "insufficient_permissions",
      });
    assert.equal(sent.length, 0);
  });
  it("rejects cross-server, text, same-channel and invalid targets", async () => {
    const other = (await ServerService.create({ name: "other", createdBy: owner.id })).server;
    const foreign = await ChannelService.create({ serverId: other.id, type: "SERVER_VOICE", createdBy: owner.id });
    const text = (await ChannelService.listByServer(server.id)).find((channel) => channel.type === "SERVER_TEXT")!;
    for (const id of [foreign.id, text.id, source.id, 0, NaN])
      await assert.rejects(VoiceMoveService.request(owner.id, source.id, id, peer.id), { code: "invalid_parameters" });
    assert.equal(sent.length, 0);
  });
  it("rejects stale membership and targets outside the server", async () => {
    await assert.rejects(VoiceMoveService.request(owner.id, source.id, target.id, outsider.id), {
      code: "insufficient_permissions",
    });
    await storage.channelLive.removeUserFromChannel(source.id, peer.id);
    await assert.rejects(VoiceMoveService.request(owner.id, source.id, target.id, peer.id), {
      code: "member_not_found",
    });
    assert.equal(sent.length, 0);
  });
  it("requires destination access and move permission at both ends for non-admins", async () => {
    PermissionService.checkUserHasServerPermission = async () => false;
    for (const deniedChannel of [source.id, target.id]) {
      PermissionService.checkUserHasAllChannelPermissions = async (channelId) => channelId !== deniedChannel;
      await assert.rejects(VoiceMoveService.request(owner.id, source.id, target.id, peer.id), {
        code: "insufficient_permissions",
      });
    }
    assert.equal(sent.length, 0);
  });
  it("grants restricted access only for the moved call and revokes it without poisoning the permission cache", async () => {
    await database.ChannelServerRole.create({
      serverId: server.id,
      channelId: target.id,
      roleId: server.defaultRoleId,
      allowPermissionMask: "0",
      denyPermissionMask: combineChannelPermissions("view_channel", "connect").toString(),
    });
    await PermissionService.invalidateServerMember(server.id, peer.id);
    assert.equal(
      await PermissionService.checkUserHasAllChannelPermissions(target.id, peer.id, "view_channel", "connect"),
      false,
    );
    await VoiceMoveService.request(owner.id, source.id, target.id, peer.id);
    assert.equal(sent[0][2].temporary, true);
    assert.equal(sent[0][2].hidden, true);
    assert.equal(
      await PermissionService.checkUserHasAllChannelPermissions(target.id, peer.id, "view_channel", "connect"),
      true,
    );
    assert.equal(await PermissionService.checkUserHasAllChannelPermissions(target.id, peer.id, "send_messages"), false);
    const user = (await storage.channelLive.getChannelLive(source.id))!.users[0];
    await storage.channelLive.addUserToChannel(target.id, target.guid, user, server.id);
    await storage.client.expire(`channel_live:${target.id}`, 5);
    assert.equal(await storage.channelLive.hasTemporaryVoiceAccess(target.id, peer.id), true);
    assert.ok((await storage.client.ttl(`channel_live:${target.id}`)) > 60);
    await storage.channelLive.removeUserFromChannel(target.id, peer.id);
    assert.equal(
      await PermissionService.checkUserHasAllChannelPermissions(target.id, peer.id, "view_channel", "connect"),
      false,
    );
    assert.equal(
      (await ChannelService.listByServerForUser(server.id, peer.id)).some((channel) => channel.id === target.id),
      false,
    );
  });
  it("expires unused grants and clears them when a room ends", async () => {
    await storage.channelLive.grantTemporaryVoiceAccess(target.id, target.guid, server.id, peer.id);
    const live = (await storage.channelLive._getChannelLive(target.id))!;
    live.temporaryVoiceAccess![peer.id].pendingUntil = Date.now() - 1;
    await storage.putRedisTTL("channel_live:" + target.id, live, 60);
    assert.equal(await storage.channelLive.hasTemporaryVoiceAccess(target.id, peer.id), false);
    await storage.channelLive.grantTemporaryVoiceAccess(target.id, target.guid, server.id, peer.id);
    await storage.channelLive.clearChannelLivekitData(target.id);
    assert.equal(await storage.channelLive.hasTemporaryVoiceAccess(target.id, peer.id), false);
  });
});
