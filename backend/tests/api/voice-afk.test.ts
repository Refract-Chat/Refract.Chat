import assert from "node:assert/strict";
import type http from "node:http";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import { combineChannelPermissions, SocketEventType } from "@refract-chat/sdk";
import database from "../../models";
import storage from "../../src/redis/redis";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ChannelService from "../../src/services/channel";
import SocketService from "../../src/services/socket";
import LivekitRoomService from "../../src/services/livekitRoom";
import PermissionService from "../../src/services/permission";
import { apiFetch, createTestServer, createTestUser } from "../helpers";

describe("voice AFK indicators", () => {
  let httpServer: http.Server, baseUrl: string;
  let owner: any, peer: any, outsider: any, server: any, channel: any;
  let occupants: Set<string>, broadcasts: any[];
  const getClient = LivekitRoomService.getClient;
  const emitToChannel = SocketService.emitToChannel;
  const update = (user: any, isAfk: unknown, extra = {}) =>
    apiFetch(baseUrl, `/livekit/afk/${channel.id}`, {
      method: "PATCH",
      token: user.token,
      body: { isAfk, ...extra },
    });
  const settings = (user: any, afkTimeoutSeconds: unknown) =>
    apiFetch(baseUrl, `/server/${server.id}`, {
      method: "PATCH",
      token: user.token,
      body: { afkTimeoutSeconds },
    });
  const liveUser = (user: any) => ({
    id: user.id,
    guid: user.guid,
    username: user.username,
    isMuted: false,
    isDeaf: false,
    streams: [],
  });

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => httpServer.close());
  beforeEach(async () => {
    const person = async (email: string) => {
      const created = await createTestUser(email);
      return { ...created, guid: (await database.User.findByPk(created.id)).guid };
    };
    owner = await person("afk-owner@test.com");
    peer = await person("afk-peer@test.com");
    outsider = await person("afk-outsider@test.com");
    server = (await ServerService.create({ name: "AFK room", createdBy: owner.id })).server;
    await ServerMemberService.addMember(server.id, peer.id);
    channel = (await ChannelService.listByServer(server.id)).find((item: any) => item.type === "SERVER_VOICE");
    occupants = new Set([owner.guid, peer.guid]);
    broadcasts = [];
    LivekitRoomService.getClient = () =>
      ({
        getParticipant: async (_room: string, identity: string) => {
          if (!occupants.has(identity)) throw Object.assign(new Error("not in room"), { code: "not_found" });
          return { identity, tracks: [] };
        },
      }) as any;
    SocketService.emitToChannel = async (...args) => {
      broadcasts.push(args);
    };
    await storage.channelLive.addUserToChannel(channel.id, channel.guid, liveUser(owner), server.id);
    await storage.channelLive.addUserToChannel(channel.id, channel.guid, liveUser(peer), server.id);
  });
  afterEach(() => {
    LivekitRoomService.getClient = getClient;
    SocketService.emitToChannel = emitToChannel;
  });

  it("updates only the authenticated participant and broadcasts only changes", async () => {
    const result = await update(owner, true, { userId: peer.id });
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    const live = await storage.channelLive.getChannelLive(channel.id);
    assert.equal(live?.users.find((user) => user.id === owner.id)?.isAfk, true);
    assert.equal(!!live?.users.find((user) => user.id === peer.id)?.isAfk, false);
    assert.equal(broadcasts.length, 1);
    assert.equal(broadcasts[0][1], SocketEventType.CHANNEL_LIVE_UPDATED);
    assert.equal((await update(owner, true)).res.status, 200);
    assert.equal(broadcasts.length, 1);
    assert.equal((await update(owner, false)).json.isAfk, false);
    assert.equal(broadcasts.length, 2);
  });

  it("requires authentication, a boolean, membership and a current voice participant", async () => {
    assert.equal(
      (await apiFetch(baseUrl, `/livekit/afk/${channel.id}`, { method: "PATCH", body: { isAfk: true } })).res.status,
      401,
    );
    for (const invalid of ["true", 1, null, {}, undefined])
      assert.equal((await update(owner, invalid)).res.status, 400);
    assert.equal((await update(outsider, true)).res.status, 403);
    occupants.delete(peer.guid);
    assert.equal(
      (await update(peer, true)).res.status,
      403,
      "a stale Redis participant is not proof of being in a call",
    );
    assert.equal(broadcasts.length, 0);
  });

  it("persists supported timers without losing configuration and requires Manage Server", async () => {
    await database.Server.update({ config: JSON.stringify({ existingSetting: "keep" }) }, { where: { id: server.id } });
    assert.equal((await settings(peer, 60)).res.status, 403);
    for (const invalid of [-1, 59, "60", null]) assert.equal((await settings(owner, invalid)).res.status, 400);
    const result = await settings(owner, 60);
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    assert.deepEqual(JSON.parse(result.json.server.config), { existingSetting: "keep", afkTimeoutSeconds: 60 });
    const audit = await apiFetch(baseUrl, `/server/${server.id}/audit-log?action=server_update`, {
      token: owner.token,
    });
    assert.deepEqual(audit.json.entries[0].details.afkTimeoutSeconds, { from: 300, to: 60 });
  });

  it("honors a moderator's temporary voice access while the moved member is in the room", async () => {
    await database.ChannelServerRole.create({
      serverId: server.id,
      channelId: channel.id,
      roleId: server.defaultRoleId,
      allowPermissionMask: "0",
      denyPermissionMask: combineChannelPermissions("view_channel", "connect").toString(),
    });
    await PermissionService.invalidateServerMember(server.id, peer.id);
    assert.equal((await update(peer, true)).res.status, 403);
    await storage.channelLive.grantTemporaryVoiceAccess(channel.id, channel.guid, server.id, peer.id);
    assert.equal((await update(peer, true)).res.status, 200);
    await storage.channelLive.revokeTemporaryVoiceAccess(channel.id, peer.id);
    assert.equal((await update(peer, false)).res.status, 403);
  });

  it("disabling a server timer clears existing indicators and refuses to re-enable them through presence updates", async () => {
    await update(owner, true);
    await update(peer, true);
    assert.equal((await settings(owner, 0)).res.status, 200);
    assert.equal(
      (await storage.channelLive.getChannelLive(channel.id))?.users.some((user) => user.isAfk),
      false,
    );
    const before = broadcasts.length;
    const result = await update(peer, true);
    assert.equal(result.res.status, 200);
    assert.equal(result.json.isAfk, false);
    assert.equal(broadcasts.length, before);
  });

  it("retains AFK through LiveKit reconciliation, accepts explicit remote resets, and clears it on leave", async () => {
    await update(peer, true);
    const duplicateJoin = await storage.channelLive.addUserToChannel(
      channel.id,
      channel.guid,
      liveUser(peer),
      server.id,
    );
    assert.equal(duplicateJoin.users.find((user) => user.id === peer.id)?.isAfk, true);
    const local = await storage.channelLive.syncUsers(channel.id, channel.guid, server.id, [
      liveUser(owner),
      liveUser(peer),
    ]);
    assert.equal(local.changed, false);
    assert.equal(local.live.users.find((user) => user.id === peer.id)?.isAfk, true);
    const remote = await storage.channelLive.syncUsers(channel.id, channel.guid, server.id, [
      liveUser(owner),
      { ...liveUser(peer), isAfk: false },
    ]);
    assert.equal(remote.changed, true);
    assert.equal(remote.live.users.find((user) => user.id === peer.id)?.isAfk, false);
    await update(peer, true);
    await storage.channelLive.removeUserFromChannel(channel.id, peer.id);
    const rejoined = await storage.channelLive.addUserToChannel(channel.id, channel.guid, liveUser(peer), server.id);
    assert.equal(!!rejoined.users.find((user) => user.id === peer.id)?.isAfk, false);
  });
});
