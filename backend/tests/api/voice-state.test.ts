import assert from "node:assert/strict";
import type http from "node:http";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import { SocketEventType } from "@refract-chat/sdk";
import database from "../../models";
import storage from "../../src/redis/redis";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ChannelService from "../../src/services/channel";
import SocketService from "../../src/services/socket";
import LivekitRoomService, { liveUserFromParticipant } from "../../src/services/livekitRoom";
import { apiFetch, createTestServer, createTestUser } from "../helpers";

describe("voice mute/deafen indicators", () => {
  let httpServer: http.Server, baseUrl: string;
  let owner: any, peer: any, outsider: any, server: any, channel: any;
  let occupants: Set<string>, broadcasts: any[];
  const getClient = LivekitRoomService.getClient;
  const emitToChannel = SocketService.emitToChannel;
  const participant = (user: any) => ({ identity: user.guid, sid: `PA_${user.id}`, tracks: [] });
  const liveUser = (user: any) => liveUserFromParticipant(user, participant(user));
  const update = (user: any, state = { isMuted: true, isDeaf: true }, extra = {}) =>
    apiFetch(baseUrl, `/livekit/state/${channel.id}`, {
      method: "PATCH",
      token: user.token,
      body: { ...state, participantSid: `PA_${user.id}`, ...extra },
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
    owner = await person("voice-state-owner@test.com");
    peer = await person("voice-state-peer@test.com");
    outsider = await person("voice-state-outsider@test.com");
    server = (await ServerService.create({ name: "Voice state", createdBy: owner.id })).server;
    await ServerMemberService.addMember(server.id, peer.id);
    channel = (await ChannelService.listByServer(server.id)).find((item: any) => item.type === "SERVER_VOICE");
    occupants = new Set([owner.guid, peer.guid]);
    broadcasts = [];
    LivekitRoomService.getClient = () =>
      ({
        getParticipant: async (_room: string, identity: string) => {
          if (!occupants.has(identity)) throw Object.assign(new Error("not in room"), { code: "not_found" });
          return participant(identity === owner.guid ? owner : peer);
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

  it("immediately broadcasts the caller's indicators and refreshes unchanged snapshots", async () => {
    const result = await update(owner, { isMuted: true, isDeaf: true }, { userId: peer.id });
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.isMuted, true);
    assert.equal(result.json.isDeaf, true);
    const live = await storage.channelLive.getChannelLive(channel.id);
    assert.equal(live?.users.find((user) => user.id === owner.id)?.isDeaf, true);
    assert.equal(live?.users.find((user) => user.id === peer.id)?.isDeaf, false);
    assert.equal(broadcasts.length, 1);
    assert.equal(broadcasts[0][1], SocketEventType.CHANNEL_LIVE_UPDATED);
    assert.equal((await update(owner)).res.status, 200);
    assert.equal(broadcasts.length, 2);
    assert.ok(broadcasts[1][2].channelLive.lastUpdated > broadcasts[0][2].channelLive.lastUpdated);
    await update(owner, { isMuted: false, isDeaf: false });
    assert.equal(broadcasts.length, 3);
    assert.equal(broadcasts[2][2].channelLive.users.find((user: any) => user.id === owner.id).isMuted, false);
  });

  it("requires authentication, booleans, channel access and the current voice connection", async () => {
    assert.equal(
      (
        await apiFetch(baseUrl, `/livekit/state/${channel.id}`, {
          method: "PATCH",
          body: { isMuted: true, isDeaf: true },
        })
      ).res.status,
      401,
    );
    for (const field of ["isMuted", "isDeaf"])
      for (const invalid of ["true", 1, null, {}, undefined])
        assert.equal((await update(owner, undefined, { [field]: invalid })).res.status, 400);
    assert.equal((await update(owner, undefined, { participantSid: "" })).res.status, 400);
    assert.equal((await update(owner, undefined, { participantSid: "PA_old-session" })).res.status, 403);
    assert.equal((await update(outsider)).res.status, 403);
    occupants.delete(peer.guid);
    assert.equal((await update(peer)).res.status, 403, "a stale Redis record does not prove LiveKit participation");
    assert.equal(broadcasts.length, 0);
  });

  it("takes the indicator from a published microphone, for callers that can't report it such as bots", async () => {
    const isMuted = (live: any) => live?.users.find((user: any) => user.id === peer.id)?.isMuted;
    const microphone = { streamType: "audio", streamData: { trackSid: "TR_mic" } };
    assert.equal(isMuted(await storage.channelLive.getChannelLive(channel.id)), true, "no microphone yet");
    assert.equal(isMuted(await storage.channelLive.addUserMediaStream(channel.id, peer.id, microphone)), false);
    assert.equal(isMuted(await storage.channelLive.removeUserMediaStream(channel.id, peer.id, "audio")), true);
    assert.equal(isMuted(await storage.channelLive.addUserMediaStream(channel.id, peer.id, microphone, true)), true);
  });

  it("always publishes a deafened participant as muted, including delayed microphone updates", async () => {
    const result = await update(owner, { isMuted: false, isDeaf: true });
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.isMuted, true);
    assert.equal(result.json.isDeaf, true);
    assert.equal(broadcasts[0][2].channelLive.users.find((user: any) => user.id === owner.id).isMuted, true);

    const delayed = await storage.channelLive.setUserMuteState(channel.id, owner.id, false);
    assert.equal(delayed?.users.find((user) => user.id === owner.id)?.isMuted, true);
    await update(owner, { isMuted: false, isDeaf: false });
    assert.equal(
      (await storage.channelLive.getChannelLive(channel.id))?.users.find((user) => user.id === owner.id)?.isMuted,
      false,
    );
  });

  it("keeps simultaneous participants' toggles alongside stream and typing changes", async () => {
    await storage.channelLive.updateUserState(channel.id, owner.id, { isMuted: false });
    await storage.channelLive.updateUserState(channel.id, peer.id, { isMuted: false });
    await Promise.all([
      storage.channelLive.updateUserState(channel.id, owner.id, { isMuted: true, isDeaf: true }),
      storage.channelLive.updateUserState(channel.id, peer.id, { isMuted: true, isDeaf: false }),
      storage.channelLive.addUserMediaStream(channel.id, peer.id, {
        streamType: "screen",
        streamData: { trackSid: "TR_screen" },
      }),
      storage.channelLive.addTypingUser(channel.id, { userId: peer.id, userGuid: peer.guid, username: peer.username }),
    ]);
    const live = await storage.channelLive.getChannelLive(channel.id);
    assert.deepEqual(
      live?.users.map((user) => [user.id, user.isMuted, user.isDeaf]),
      [
        [owner.id, true, true],
        [peer.id, true, false],
      ],
    );
    assert.equal(live?.users.find((user) => user.id === peer.id)?.streams[0].streamType, "screen");
    assert.equal(live?.typing[0].userId, peer.id);
  });

  it("repairs missing presence and survives delayed join snapshots and voice reconciliation", async () => {
    await storage.channelLive.removeUserFromChannel(channel.id, owner.id);
    assert.equal((await update(owner, { isMuted: false, isDeaf: true })).res.status, 200);
    const joined = await storage.channelLive.addUserToChannel(
      channel.id,
      channel.guid,
      liveUser(owner),
      server.id,
      true,
    );
    assert.equal(joined.users.find((user) => user.id === owner.id)?.isDeaf, true);
    assert.equal(joined.users.find((user) => user.id === owner.id)?.isMuted, true);
    const synced = await storage.channelLive.syncUsers(channel.id, channel.guid, server.id, [
      { ...liveUser(owner), isMuted: false },
      liveUser(peer),
    ]);
    assert.equal(
      synced.live.users.find((user) => user.id === owner.id)?.isMuted,
      true,
      "LiveKit must not clear the mute implied by deafening",
    );
    assert.equal(synced.live.users.find((user) => user.id === owner.id)?.isDeaf, true);
    await storage.channelLive.removeUserFromChannel(channel.id, owner.id);
    const rejoined = await storage.channelLive.addUserToChannel(
      channel.id,
      channel.guid,
      liveUser(owner),
      server.id,
      true,
    );
    assert.equal(rejoined.users.find((user) => user.id === owner.id)?.isDeaf, false);
  });

  it("accepts authoritative deafen updates and resets from a federated call owner", async () => {
    for (const isDeaf of [true, false]) {
      const synced = await storage.channelLive.syncUsers(
        channel.id,
        channel.guid,
        server.id,
        [{ ...liveUser(owner), isMuted: false, isDeaf }],
        undefined,
        false,
      );
      assert.equal(synced.live.users[0].isDeaf, isDeaf);
      assert.equal(synced.live.users[0].isMuted, isDeaf);
      assert.equal(synced.changed, true);
    }
  });
});
