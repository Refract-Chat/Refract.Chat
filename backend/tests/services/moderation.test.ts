import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "mocha";
import { SocketEventType, combineChannelPermissions, combineServerPermissions } from "@refract-chat/sdk";

import { createTestUser } from "../helpers";
import database from "../../models";
import ModerationService, { ModerationError } from "../../src/services/moderation";
import LivekitRoomService from "../../src/services/livekitRoom";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ServerRoleService from "../../src/services/serverRole";
import ChannelService from "../../src/services/channel";
import ChannelRoleService from "../../src/services/channelRole";
import PermissionService from "../../src/services/permission";
import SocketService from "../../src/services/socket";
import storage from "../../src/redis/redis";

/** assert a moderation call fails with this error code */
async function rejectsWith(action: Promise<unknown>, code: string) {
  await assert.rejects(action, (error: unknown) => error instanceof ModerationError && error.code === code);
}

describe("moderation", () => {
  let owner: any, mod: any, peer: any, other: any, server: any, roles: any;
  let text: any, voice: any, peerGuid: string;
  let toUsers: any[], toServers: any[], removed: string[][];

  const emitToUser = SocketService.emitToUser;
  const emitToServer = SocketService.emitToServer;
  const removeParticipant = LivekitRoomService.removeParticipant;
  const getClient = LivekitRoomService.getClient;

  const joinCall = (userId: number, guid: string) =>
    storage.channelLive.addUserToChannel(
      voice.id,
      voice.guid,
      { id: userId, guid, username: `user-${userId}`, isMuted: false, isDeaf: false, streams: [] },
      server.id,
    );

  beforeEach(async () => {
    owner = await createTestUser("mod-owner@test.com");
    mod = await createTestUser("mod-mod@test.com");
    peer = await createTestUser("mod-peer@test.com");
    other = await createTestUser("mod-other@test.com");

    const created = await ServerService.create({ name: "moderated", createdBy: owner.id });
    server = created.server;
    roles = created.roles;
    for (const user of [mod, peer, other]) await ServerMemberService.addMember(server.id, user.id);

    // a moderator holds the two new server permissions, and move_members in channels
    const moderatorRole = await ServerRoleService.create({
      serverId: server.id,
      name: "Moderator",
      serverPermissionMask: combineServerPermissions("timeout_members", "ban_members"),
      defaultChannelPermissionMask:
        ServerService.DEFAULT_CHANNEL_MEMBER_PERMS | combineChannelPermissions("move_members"),
    });
    await ServerMemberService.assignRoleToMember(server.id, mod.id, moderatorRole.id);

    text = (await ChannelService.listByServer(server.id)).find((channel: any) => channel.type === "SERVER_TEXT");
    voice = (await ChannelService.listByServer(server.id)).find((channel: any) => channel.type === "SERVER_VOICE");
    peerGuid = (await database.User.findByPk(peer.id)).guid;

    toUsers = [];
    toServers = [];
    removed = [];
    SocketService.emitToUser = async (...args: any[]) => {
      toUsers.push(args);
    };
    SocketService.emitToServer = async (...args: any[]) => {
      toServers.push(args);
    };
    LivekitRoomService.removeParticipant = async (roomName: string, identity: string) => {
      removed.push([roomName, identity]);
      return true;
    };
    LivekitRoomService.getClient = () =>
      ({
        getParticipant: async () => {
          throw Object.assign(new Error("absent"), { code: "not_found" });
        },
        listParticipants: async (roomName: string) => {
          const channel = await database.Channel.findOne({ where: { guid: roomName } });
          const room = channel && (await storage.channelLive.getChannelLive(channel.id));
          return (room?.users ?? []).map((person: any) => ({ identity: person.guid, metadata: "" }));
        },
      }) as any;
  });

  afterEach(() => {
    SocketService.emitToUser = emitToUser;
    SocketService.emitToServer = emitToServer;
    LivekitRoomService.removeParticipant = removeParticipant;
    LivekitRoomService.getClient = getClient;
  });

  it("times a member out of sending, reacting and voice until it ends", async () => {
    await joinCall(peer.id, peerGuid);
    await ModerationService.timeout(mod.id, server.id, peer.id, 600, "  calm down  ");

    const textPerms = await PermissionService.getUserChannelPermissions(text.id, peer.id);
    const voicePerms = await PermissionService.getUserChannelPermissions(voice.id, peer.id);
    assert.equal(await PermissionService.checkUserHasAllChannelPermissions(text.id, peer.id, "view_channel"), true);
    assert.equal(textPerms & combineChannelPermissions("send_messages", "add_reactions", "upload_files"), 0n);
    assert.equal(voicePerms & combineChannelPermissions("connect", "speak"), 0n);

    // taken out of the call they were in, by LiveKit and by their own client
    assert.deepEqual(removed, [[voice.guid, peerGuid]]);
    assert.ok(toUsers.some(([id, event]) => id === peer.id && event === SocketEventType.VOICE_DISCONNECTED));
    assert.ok(
      toServers.some(
        ([, event, data]) => event === SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED && data.userId === peer.id,
      ),
    );

    const [notice] = await ModerationService.listNotices(peer.id);
    assert.equal(notice.action, "timeout");
    assert.equal(notice.message, "calm down");
    assert.equal(notice.serverName, "moderated");
    assert.ok(notice.expiresAt);

    // once the deadline passes the permissions come back on their own
    await database.ServerMember.update(
      { timeoutUntil: new Date(Date.now() - 1000) },
      { where: { serverId: server.id, userId: peer.id } },
    );
    assert.equal(await PermissionService.checkUserHasAllChannelPermissions(text.id, peer.id, "send_messages"), true);
  });

  it("lifts a timeout early", async () => {
    await ModerationService.timeout(mod.id, server.id, peer.id, 600);
    await ModerationService.removeTimeout(mod.id, server.id, peer.id);
    assert.equal(await PermissionService.checkUserHasAllChannelPermissions(text.id, peer.id, "send_messages"), true);
    // no message given, so nothing waits for them
    assert.deepEqual(await ModerationService.listNotices(peer.id), []);
  });

  it("needs the permission, and never reaches yourself, the owner, or an admin unless you are the owner", async () => {
    await rejectsWith(ModerationService.timeout(peer.id, server.id, other.id, 60), "insufficient_permissions");
    await rejectsWith(ModerationService.ban(peer.id, server.id, other.id), "insufficient_permissions");
    await rejectsWith(ModerationService.timeout(mod.id, server.id, mod.id, 60), "invalid_parameters");
    await rejectsWith(ModerationService.timeout(mod.id, server.id, owner.id, 60), "insufficient_permissions");
    await rejectsWith(ModerationService.timeout(mod.id, server.id, peer.id, 0), "invalid_parameters");
    await rejectsWith(ModerationService.timeout(mod.id, server.id, peer.id, 29 * 24 * 3600), "invalid_parameters");
    await rejectsWith(
      ModerationService.timeout(mod.id, server.id, peer.id, 60, "x".repeat(1001)),
      "invalid_parameters",
    );

    await ServerMemberService.assignRoleToMember(server.id, other.id, roles.admin.id);
    await rejectsWith(ModerationService.timeout(mod.id, server.id, other.id, 60), "insufficient_permissions");
    await ModerationService.timeout(owner.id, server.id, other.id, 60);
  });

  it("removes someone from a call only with move members, and only while they are in it", async () => {
    await rejectsWith(ModerationService.disconnectFromVoice(mod.id, voice.id, peer.id), "member_not_found");
    await joinCall(peer.id, peerGuid);
    await rejectsWith(ModerationService.disconnectFromVoice(other.id, voice.id, peer.id), "insufficient_permissions");
    await rejectsWith(ModerationService.disconnectFromVoice(mod.id, text.id, peer.id), "channel_not_found");

    await ModerationService.disconnectFromVoice(mod.id, voice.id, peer.id, "wrong channel");
    assert.deepEqual(removed, [[voice.guid, peerGuid]]);
    assert.ok(
      toUsers.some(
        ([id, event, data]) =>
          id === peer.id && event === SocketEventType.VOICE_DISCONNECTED && data.channelId === voice.id,
      ),
    );
    const [notice] = await ModerationService.listNotices(peer.id);
    assert.equal(notice.action, "voice_kick");
    assert.equal(notice.channelName, voice.name);
    // a voice kick is not a timeout: they can still rejoin
    assert.equal(await PermissionService.checkUserHasAllChannelPermissions(voice.id, peer.id, "connect"), true);
  });

  it("bans a member out of the server and its calls, and keeps the message for them", async () => {
    await joinCall(peer.id, peerGuid);
    await ModerationService.ban(mod.id, server.id, peer.id, { message: "spam" });

    assert.equal(await ServerMemberService.checkMembership(server.id, peer.id), null);
    assert.equal(await ModerationService.isBanned(server.id, peer.id), true);
    assert.deepEqual(removed, [[voice.guid, peerGuid]]);
    assert.ok(toUsers.some(([id, event]) => id === peer.id && event === SocketEventType.SERVER_MEMBER_LEFT));

    // the notice outlives the membership, so it still reaches them
    const [notice] = await ModerationService.listNotices(peer.id);
    assert.equal(notice.action, "ban");
    assert.equal(notice.message, "spam");
  });

  it("keeps a notice until its own user acknowledges it", async () => {
    await ModerationService.timeout(mod.id, server.id, peer.id, 60, "read this");
    const [notice] = await ModerationService.listNotices(peer.id);

    assert.equal(await ModerationService.acknowledgeNotice(other.id, notice.id), false);
    assert.equal((await ModerationService.listNotices(peer.id)).length, 1);

    assert.equal(await ModerationService.acknowledgeNotice(peer.id, notice.id), true);
    assert.deepEqual(await ModerationService.listNotices(peer.id), []);
    assert.equal(await ModerationService.acknowledgeNotice(peer.id, notice.id), false);
  });
});

describe("server visibility", () => {
  it("leaves out a server whose channels a member can view none of", async () => {
    const owner = await createTestUser("visible-owner@test.com");
    const peer = await createTestUser("visible-peer@test.com");
    const { server, roles } = await ServerService.create({ name: "visibility", createdBy: owner.id });
    await ServerMemberService.addMember(server.id, peer.id);

    const listed = async (userId: number) => (await ServerService.listByUser(userId)).map((item: any) => item.id);
    assert.deepEqual(await listed(peer.id), [server.id]);

    // deny the member role view on every channel
    for (const channel of await ChannelService.listByServer(server.id)) {
      await ChannelRoleService.setOverride(
        server.id,
        channel.id,
        roles.member.id,
        0n,
        combineChannelPermissions("view_channel"),
      );
      await PermissionService.invalidateChannelPermissions(server.id, channel.id);
    }

    assert.deepEqual(await listed(peer.id), []);
    // the owner still sees it, to put the roles right
    assert.deepEqual(await listed(owner.id), [server.id]);
  });
});
