import assert from "node:assert/strict";
import http from "node:http";
import { beforeEach, afterEach, describe, it, after, before } from "mocha";
import jwt from "jsonwebtoken";
import { TrackSource } from "livekit-server-sdk";
import {
  combineChannelPermissions,
  ENTRANCE_SOUND_ATTRIBUTE,
  SocketEventType,
  type IClientKind,
} from "@refract-chat/sdk";
import database from "../../models";
import { createTestUser, apiFetch, createTestServer } from "../helpers";
import LivekitRoomService, { liveUserFromParticipant } from "../../src/services/livekitRoom";
import TokenService from "../../src/services/token";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ChannelService from "../../src/services/channel";
import ChannelRoleService from "../../src/services/channelRole";
import PermissionService from "../../src/services/permission";
import ModerationService from "../../src/services/moderation";
import SocketService from "../../src/services/socket";
import UserService from "../../src/services/user";
import ActivityService from "../../src/services/activity";
import storage from "../../src/redis/redis";
import LivekitWebhookController from "../../src/controllers/livekitWebhook";
import AutoBadgeService from "../../src/services/autoBadge";

describe("ongoing voice authorisation", () => {
  const getClient = LivekitRoomService.getClient;
  const emitToUser = SocketService.emitToUser;
  let owner: any, user: any, server: any, role: any, channel: any, session: any;
  let participants: any[], updates: any[], removals: any[], offline: boolean;
  let api: any;

  beforeEach(async () => {
    owner = await createTestUser("voice-owner@test.com");
    const peer = await createTestUser("voice-peer@test.com");
    user = await database.User.findByPk(peer.id);
    session = await TokenService.findByToken(peer.token);
    const created = await ServerService.create({ name: "voice enforcement", createdBy: owner.id });
    server = created.server;
    role = created.roles.member;
    await ServerMemberService.addMember(server.id, user.id);
    channel = (await ChannelService.listByServer(server.id)).find((item: any) => item.type === "SERVER_VOICE");
    participants = [];
    updates = [];
    removals = [];
    offline = false;
    const online = () => {
      if (offline) throw new Error("provider offline");
    };
    api = {
      listRooms: async () => {
        online();
        return [{ name: channel.guid }];
      },
      listParticipants: async () => {
        online();
        return [...participants];
      },
      getParticipant: async (_room: string, identity: string) => {
        online();
        const found = participants.find((p) => p.identity === identity);
        if (!found) throw Object.assign(new Error("missing"), { code: "not_found" });
        return found;
      },
      updateParticipant: async (room: string, identity: string, options: any) => {
        online();
        updates.push({ room, identity, permission: options.permission });
        const participant = participants.find((p) => p.identity === identity);
        participant.permission = { ...participant.permission, ...options.permission };
        return participant;
      },
      removeParticipant: async (room: string, identity: string) => {
        online();
        removals.push({ room, identity });
        participants = participants.filter((p) => p.identity !== identity);
      },
      deleteRoom: async () => {
        online();
        participants = [];
      },
    };
    LivekitRoomService.getClient = () => api;
    SocketService.emitToUser = async () => {};
  });
  afterEach(() => {
    LivekitRoomService.getClient = getClient;
    SocketService.emitToUser = emitToUser;
  });

  async function join(client: IClientKind = "desktop") {
    const result = await TokenService.generateLivekitToken(
      user.id,
      user.guid,
      channel.id,
      channel.guid,
      user.username,
      session.guid,
      client,
    );
    assert.ok(result);
    const payload = jwt.verify(result.token, process.env.LIVEKIT_API_SECRET!) as any;
    const participant: any = {
      identity: user.guid,
      metadata: payload.metadata,
      permission: {
        canSubscribe: false,
        canPublish: false,
        canPublishData: false,
        canUpdateMetadata: false,
        canPublishSources: [],
      },
    };
    participants.push(participant);
    return { payload, participant };
  }

  it("issues short entry tokens without media access and requires a valid parent session", async () => {
    assert.equal(
      await TokenService.generateLivekitToken(user.id, user.guid, channel.id, channel.guid, user.username, "unknown"),
      null,
    );
    const { payload, participant } = await join();
    assert.equal(payload.exp - payload.nbf, 30);
    assert.equal(payload.video.canSubscribe, false);
    assert.equal(payload.video.canPublish, false);
    assert.equal(payload.video.canPublishData, false);
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), true);
    assert.equal(participant.permission.canSubscribe, true);
    assert.equal(participant.permission.canPublishSources.includes(TrackSource.MICROPHONE), true);
  });

  it("keeps replacement audio, camera and screen tracks when earlier events arrive late", async () => {
    const { participant } = await join();
    for (const [source, streamType, start, stop, badge] of [
      [
        TrackSource.MICROPHONE,
        "audio",
        SocketEventType.CHANNEL_USER_AUDIO_START,
        SocketEventType.CHANNEL_USER_AUDIO_STOP,
        null,
      ],
      [
        TrackSource.CAMERA,
        "webcam",
        SocketEventType.CHANNEL_USER_WEBCAM_START,
        SocketEventType.CHANNEL_USER_WEBCAM_STOP,
        "webcam",
      ],
      [
        TrackSource.SCREEN_SHARE,
        "screen",
        SocketEventType.CHANNEL_USER_SCREEN_START,
        SocketEventType.CHANNEL_USER_SCREEN_STOP,
        "screen_share",
      ],
    ] as const) {
      participant.sid = "connection";
      participant.tracks = [];
      await storage.channelLive.addUserToChannel(
        channel.id,
        channel.guid,
        liveUserFromParticipant(user, participant),
        server.id,
      );
      const emit = SocketService.emitToChannel;
      const record = AutoBadgeService.recordAction;
      const events: string[] = [],
        badges: string[] = [];
      SocketService.emitToChannel = async (_id, event) => {
        events.push(event);
      };
      AutoBadgeService.recordAction = (_id, action) => {
        badges.push(action);
      };
      const event = (sid: string) => ({
        room: { name: channel.guid },
        participant,
        track: { sid, source, muted: false },
      });
      try {
        participant.tracks = [event("old").track];
        await LivekitWebhookController.handleTrackPublished(event("old"));
        participant.tracks = [event("new").track];
        // The delayed publish payload says unmuted; the provider knows it has since muted.
        participant.tracks[0].muted = true;
        await LivekitWebhookController.handleTrackPublished(event("new"));
        if (source === TrackSource.MICROPHONE) {
          assert.equal((await storage.channelLive.getChannelLive(channel.id))?.users[0].isMuted, true);
          await storage.channelLive.setUserMuteState(channel.id, user.id, false);
        }
        await LivekitWebhookController.handleTrackUnpublished(event("old"));
        await LivekitWebhookController.handleTrackPublished(event("old"));
        const live = await storage.channelLive.getChannelLive(channel.id);
        assert.equal(live?.users[0].streams[0].streamData.trackSid, "new");
        if (source === TrackSource.MICROPHONE) assert.equal(live?.users[0].isMuted, false);
        assert.deepEqual(events, [start, start]);
        assert.deepEqual(badges, badge ? [badge, badge] : []);
        participant.tracks = [];
        await LivekitWebhookController.handleTrackUnpublished(event("new"));
        const left = (await storage.channelLive.getChannelLive(channel.id))?.users[0];
        assert.deepEqual(left?.streams, []);
        if (source === TrackSource.MICROPHONE) assert.equal(left?.isMuted, true);
        assert.deepEqual(events, [start, start, stop]);
      } finally {
        SocketService.emitToChannel = emit;
        AutoBadgeService.recordAction = record;
      }
    }
  });

  it("keeps a call on an expired session while its sign-in lives, and ends it with the sign-in", async () => {
    const { participant } = await join();
    const login = await TokenService.issueLogin(user.id);
    const guid = (await TokenService.findByToken(login.refreshToken)).guid;
    const past = new Date(Date.now() - 1000);
    await database.UserToken.update({ parentGuid: guid, expiresAt: past }, { where: { guid: session.guid } });
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), true);

    await database.UserToken.update({ expiresAt: past }, { where: { guid } });
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), false);
  });

  it("removes a call whose expired session has no sign-in", async () => {
    const { participant } = await join();
    await database.UserToken.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { guid: session.guid } });
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), false);
  });

  it("revokes an already published source when channel permission changes", async () => {
    const { participant } = await join();
    await LivekitRoomService.enforceParticipant(channel.guid, participant);
    updates = [];
    await ChannelRoleService.setOverride(server.id, channel.id, role.id, 0n, combineChannelPermissions("speak"));
    await PermissionService.invalidateChannelPermissions(server.id, channel.id);
    assert.equal(updates.length, 1, "apply the complete source grant atomically");
    assert.equal(updates[0].permission.canPublish, true, "other permitted sources remain enabled");
    assert.equal(participant.permission.canPublishSources.includes(TrackSource.MICROPHONE), false);
    assert.equal(participant.permission.canSubscribe, true);
    assert.equal(removals.length, 0);
  });

  it("grants the soundboard track only alongside speaking", async () => {
    const { participant } = await join();
    await LivekitRoomService.enforceParticipant(channel.guid, participant);
    assert.equal(participant.permission.canPublishSources.includes(TrackSource.UNKNOWN), true);

    await ChannelRoleService.setOverride(
      server.id,
      channel.id,
      role.id,
      0n,
      combineChannelPermissions("use_soundboard"),
    );
    await PermissionService.invalidateChannelPermissions(server.id, channel.id);
    assert.equal(participant.permission.canPublishSources.includes(TrackSource.UNKNOWN), false);
    assert.equal(participant.permission.canPublishSources.includes(TrackSource.MICROPHONE), true);

    // losing speak silences the soundboard too, even with use_soundboard allowed
    await ChannelRoleService.setOverride(
      server.id,
      channel.id,
      role.id,
      combineChannelPermissions("use_soundboard"),
      combineChannelPermissions("speak"),
    );
    await PermissionService.invalidateChannelPermissions(server.id, channel.id);
    assert.equal(participant.permission.canPublishSources.includes(TrackSource.UNKNOWN), false);
  });

  it("announces an entrance clip for desktop and mobile clients allowed to play an existing server sound", async () => {
    const sound = await database.ServerSound.create({
      guid: "sound_entrance",
      serverId: server.id,
      name: "Entrance",
      mediaId: 1,
      durationMs: 1000,
      createdBy: user.id,
    });
    const select = async (soundId: number) =>
      user.update({ preferences: JSON.stringify({ entranceSounds: { [server.id]: soundId } }) });
    await select(sound.id);
    assert.equal((await join()).payload.attributes[ENTRANCE_SOUND_ATTRIBUTE], String(sound.id));
    assert.equal((await join("mobile")).payload.attributes[ENTRANCE_SOUND_ATTRIBUTE], String(sound.id));

    await ChannelRoleService.setOverride(
      server.id,
      channel.id,
      role.id,
      0n,
      combineChannelPermissions("use_soundboard"),
    );
    await PermissionService.invalidateChannelPermissions(server.id, channel.id);
    assert.equal((await join()).payload.attributes[ENTRANCE_SOUND_ATTRIBUTE], undefined);
    assert.equal((await join("mobile")).payload.attributes[ENTRANCE_SOUND_ATTRIBUTE], undefined);

    await ChannelRoleService.setOverride(server.id, channel.id, role.id, 0n, 0n);
    await PermissionService.invalidateChannelPermissions(server.id, channel.id);
    await sound.update({ serverId: server.id + 1 });
    assert.equal((await join()).payload.attributes[ENTRANCE_SOUND_ATTRIBUTE], undefined);
    await sound.destroy();
    assert.equal((await join()).payload.attributes[ENTRANCE_SOUND_ATTRIBUTE], undefined);
  });

  it("lets everyone in a direct message share their camera and screen, not only whoever started it", async () => {
    // the owner starts it, so the peer joins as a MEMBER
    const dm: any = await ChannelService.createPrivateChannel([owner.id, user.id]);
    channel = dm;
    const { participant } = await join();
    assert.equal(await LivekitRoomService.enforceParticipant(dm.guid, participant), true);
    for (const source of [TrackSource.MICROPHONE, TrackSource.CAMERA, TrackSource.SCREEN_SHARE]) {
      assert.equal(participant.permission.canPublishSources.includes(source), true, `missing ${source}`);
    }
  });

  it("disconnects existing participants when role changes remove connect", async () => {
    const { participant } = await join();
    await LivekitRoomService.enforceParticipant(channel.guid, participant);
    await database.ServerRole.update(
      { defaultChannelPermissionMask: combineChannelPermissions("view_channel").toString() },
      { where: { id: role.id } },
    );
    await PermissionService.invalidateRolePermissions(server.id, role.id);
    assert.equal(participants.length, 0);
    assert.equal(await database.UserToken.count({ where: { userId: user.id, tokenType: "LIVEKIT" } }), 0);
  });

  it("rejects a stale join after its parent application session was revoked", async () => {
    const { participant } = await join();
    await database.UserToken.destroy({ where: { id: session.id } });
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), false);
    assert.equal(participants.length, 0);
    assert.equal(updates.length, 0);
  });

  it("retains active authorisation after entry TTL but ends it when the parent session expires", async () => {
    const { participant, payload } = await join();
    const guid = JSON.parse(payload.metadata).voiceTokenGuid;
    await database.UserToken.update({ expiresAt: new Date(0) }, { where: { guid } });
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, participant), true);
    await database.UserToken.update({ expiresAt: new Date(0) }, { where: { id: session.id } });
    await LivekitRoomService.reconcileActiveRooms();
    assert.equal(participants.length, 0);
  });

  it("persists failed revocation for retry independently of process memory", async () => {
    await join();
    offline = true;
    assert.equal(await LivekitRoomService.revokeUserSessions(user.id, session.guid), false);
    assert.equal(await database.VoiceEnforcement.count(), 1);
    assert.equal(await database.UserToken.count({ where: { userId: user.id, tokenType: "LIVEKIT" } }), 0);
    offline = false;
    await database.VoiceEnforcement.update({ nextAttemptAt: new Date(0) }, { where: {} });
    await LivekitRoomService.retryPending();
    assert.equal(participants.length, 0);
    assert.equal(await database.VoiceEnforcement.count(), 0);
  });

  it("reports an unconfirmed moderation disconnect and retries it after outage", async () => {
    await join();
    await storage.channelLive.addUserToChannel(
      channel.id,
      channel.guid,
      { id: user.id, guid: user.guid, username: user.username, isMuted: false, isDeaf: false, streams: [] },
      server.id,
    );
    offline = true;
    await assert.rejects(
      ModerationService.disconnectFromVoice(owner.id, channel.id, user.id),
      (error: any) => error.status === 503 && error.message.includes("retried automatically"),
    );
    assert.equal(await database.VoiceEnforcement.count(), 1);
    offline = false;
    await database.VoiceEnforcement.update({ nextAttemptAt: new Date(0) }, { where: {} });
    await LivekitRoomService.retryPending();
    assert.equal(participants.length, 0);
  });

  it("completes a leave and keeps one retry when LiveKit cannot remove a stale participant", async () => {
    await join();
    // a participant left on a LiveKit node that has since restarted is still
    // listed, but no server answers for its removal
    api.removeParticipant = async () => {
      throw Object.assign(new Error("no response from servers"), { code: "unavailable", status: 503 });
    };
    assert.equal(await ServerMemberService.removeMember(server.id, user.id), true);
    assert.ok(!(await ServerMemberService.checkMembership(server.id, user.id)));
    await LivekitRoomService.reconcileActiveRooms();
    await LivekitRoomService.reconcileActiveRooms();
    assert.equal(await database.VoiceEnforcement.count({ where: { action: "remove" } }), 1);
  });

  it("revokes every token LiveKit gave a removed participant up to the removal, the refreshed ones too", async () => {
    const calls: { identity: string; revokeTokenTs?: bigint }[] = [];
    api.removeParticipant = async (_room: string, identity: string, options?: { revokeTokenTs?: bigint }) => {
      calls.push({ identity, revokeTokenTs: options?.revokeTokenTs });
    };
    const before = Math.floor(Date.now() / 1000);
    assert.equal(await LivekitRoomService.removeParticipant(channel.guid, user.guid), true);
    const after = Math.floor(Date.now() / 1000);
    assert.equal(calls.length, 1);
    // whole seconds, as LiveKit compares them
    const at = Number(calls[0].revokeTokenTs);
    assert.ok(at >= before && at <= after, String(at));

    // a voice server whose clock is over a minute out refuses the time, and still removes them without it
    calls.length = 0;
    api.removeParticipant = async (_room: string, identity: string, options?: { revokeTokenTs?: bigint }) => {
      calls.push({ identity, revokeTokenTs: options?.revokeTokenTs });
      if (options?.revokeTokenTs) {
        throw Object.assign(new Error("invalid revoke_token_ts"), { code: "invalid_argument", status: 400 });
      }
    };
    assert.equal(await LivekitRoomService.removeParticipant(channel.guid, user.guid), true);
    assert.deepEqual(
      calls.map((call) => call.revokeTokenTs === undefined),
      [false, true],
    );

    // anything else is left for the retry, not repeated without revoking
    calls.length = 0;
    api.removeParticipant = async (_room: string, identity: string, options?: { revokeTokenTs?: bigint }) => {
      calls.push({ identity, revokeTokenTs: options?.revokeTokenTs });
      throw Object.assign(new Error("could not revoke token"), { code: "unavailable", status: 503 });
    };
    assert.equal(await LivekitRoomService.removeParticipant(channel.guid, user.guid), false);
    assert.equal(calls.length, 1);
  });

  it("reconciles actual rooms even when Redis missed a participant webhook", async () => {
    const { participant } = await join();
    assert.equal(await storage.channelLive.getChannelLive(channel.id), null);
    await database.User.update({ instanceRole: "DENIED" }, { where: { id: user.id } });
    await LivekitRoomService.reconcileActiveRooms();
    assert.equal(participants.length, 0);
    assert.equal(updates.length, 0);
  });

  it("ignores a delayed webhook for an identity whose connection has been replaced", async () => {
    const { participant } = await join();
    participant.sid = "new-connection";
    const oldEvent = { ...participant, sid: "old-connection" };
    assert.equal(await LivekitRoomService.enforceParticipant(channel.guid, oldEvent), false);
    assert.equal(updates.length, 0);
    assert.equal(removals.length, 0);
    assert.equal(participants.length, 1);
  });

  it("preserves a replacement connection and its access when a leave is stale or cannot be verified", async () => {
    const { participant } = await join();
    participant.sid = "replacement";
    participant.tracks = [];
    await storage.channelLive.grantTemporaryVoiceAccess(channel.id, channel.guid, server.id, user.id);
    await storage.channelLive.addUserToChannel(
      channel.id,
      channel.guid,
      liveUserFromParticipant(user, participant),
      server.id,
    );
    const events: unknown[] = [];
    SocketService.emitToUser = async (...args) => {
      events.push(args);
    };
    for (const unavailable of [false, true]) {
      offline = unavailable;
      await LivekitWebhookController.handleParticipantLeft({
        room: { name: channel.guid },
        participant: { identity: user.guid, name: user.username, sid: "old" },
      });
      assert.equal((await storage.channelLive.getChannelLive(channel.id))?.users.length, 1);
      assert.equal(await storage.channelLive.hasTemporaryVoiceAccess(channel.id, user.id), true);
      assert.deepEqual(events, []);
    }
  });

  it("revoking an older application session preserves another session using the same voice identity", async () => {
    const olderSession = session;
    const first = await join();
    const secondSession = await TokenService.issue(user.id, "SESSION");
    session = secondSession.record;
    const second = await join();
    participants = [second.participant];
    let notified = false;
    SocketService.emitToUser = async () => {
      notified = true;
    };
    await LivekitRoomService.revokeUserSessions(user.id, olderSession.guid);
    assert.equal(participants.length, 1);
    assert.equal(removals.length, 0);
    assert.equal(notified, false);
    assert.equal(
      await database.UserToken.count({ where: { guid: JSON.parse(first.payload.metadata).voiceTokenGuid } }),
      0,
    );
    assert.equal(
      await database.UserToken.count({ where: { guid: JSON.parse(second.payload.metadata).voiceTokenGuid } }),
      1,
    );
    assert.equal(second.participant.permission.canSubscribe, true);
  });

  it("a persisted but unattempted kick does not remove a subsequently authorised connection", async () => {
    const { participant } = await join();
    await database.VoiceEnforcement.create({
      action: "remove",
      roomName: channel.guid,
      identity: user.guid,
      createdAt: new Date(Date.now() - 5000),
      nextAttemptAt: new Date(0),
    });
    await LivekitRoomService.retryPending();
    assert.equal(participants.length, 1);
    assert.equal(removals.length, 0);
    assert.equal(participant.permission.canSubscribe, true);
    assert.equal(await database.VoiceEnforcement.count(), 0);
  });

  /**
   * A second voice channel, and a voice server that tells its rooms apart, for
   * one person in two calls: `enter` is a device joining a channel at a given time.
   */
  async function twoCalls() {
    const second: any = await ChannelService.create({
      serverId: server.id,
      name: "second call",
      type: "SERVER_VOICE",
      createdBy: owner.id,
    });
    const rooms = new Map<string, any[]>([
      [channel.guid, []],
      [second.guid, []],
    ]);
    const find = (room: string, identity: string) => rooms.get(room)?.find((p) => p.identity === identity);
    api.listRooms = async () => [...rooms.keys()].map((name) => ({ name }));
    api.listParticipants = async (room: string) => [...(rooms.get(room) ?? [])];
    api.getParticipant = async (room: string, identity: string) => {
      const found = find(room, identity);
      if (!found) throw Object.assign(new Error("missing"), { code: "not_found" });
      return found;
    };
    api.updateParticipant = async (room: string, identity: string, options: any) => {
      const participant = find(room, identity);
      participant.permission = { ...participant.permission, ...options.permission };
      return participant;
    };
    api.removeParticipant = async (room: string, identity: string) => {
      removals.push({ room, identity });
      rooms.set(
        room,
        (rooms.get(room) ?? []).filter((p) => p.identity !== identity),
      );
    };
    const enter = async (target: any, joinedAtMs: bigint) => {
      const result = await TokenService.generateLivekitToken(
        user.id,
        user.guid,
        target.id,
        target.guid,
        user.username,
        session.guid,
      );
      assert.ok(result);
      const payload = jwt.verify(result.token, process.env.LIVEKIT_API_SECRET!) as any;
      const participant: any = {
        identity: user.guid,
        metadata: payload.metadata,
        joinedAtMs,
        tracks: [],
        permission: { canSubscribe: true, canPublish: false, canPublishData: false, canPublishSources: [] },
      };
      // within one room a newer connection takes over the identity, as LiveKit does; a
      // stale entry left beside it would answer getParticipant with the wrong join time
      rooms.set(target.guid, [...rooms.get(target.guid)!.filter((p) => p.identity !== user.guid), participant]);
      await storage.channelLive.addUserToChannel(
        target.id,
        target.guid,
        { id: user.id, guid: user.guid, username: user.username, isMuted: false, isDeaf: false, streams: [] },
        server.id,
      );
      return { participant, tokenGuid: JSON.parse(payload.metadata).voiceTokenGuid as string };
    };
    const told: any[] = [];
    SocketService.emitToUser = async (...args) => {
      told.push(args);
    };
    return { second, rooms, enter, told };
  }

  it("joining a call on another device ends the older call in another channel, and tells that device why", async () => {
    const { second, rooms, enter, told } = await twoCalls();
    const desktop = await enter(channel, 1000n);
    const phone = await enter(second, 2000n);
    await LivekitRoomService.endOtherCalls(second.guid, phone.participant);
    assert.deepEqual(removals, [{ room: channel.guid, identity: user.guid }]);
    assert.deepEqual(told, [
      [user.id, SocketEventType.VOICE_DISCONNECTED, { channelId: channel.id, reason: "joined_elsewhere" }],
    ]);
    assert.equal(rooms.get(second.guid)!.length, 1, "the call just joined is kept");
    // the older call's authorisation goes with it, so that device cannot simply reconnect
    assert.equal(await database.UserToken.count({ where: { guid: desktop.tokenGuid } }), 0);
    assert.equal(await database.UserToken.count({ where: { guid: phone.tokenGuid } }), 1);
    assert.equal(await database.VoiceEnforcement.count(), 0);
  });

  it("a join heard about late does not end the call that person has since moved to", async () => {
    const { second, enter, told } = await twoCalls();
    const earlier = await enter(channel, 1000n);
    await enter(second, 2000n);
    await LivekitRoomService.endOtherCalls(channel.guid, earlier.participant);
    assert.deepEqual(removals, []);
    assert.deepEqual(told, []);
    // two joins in the same millisecond still leave exactly one call
    const { participant: tied } = await enter(second, 1000n);
    removals.length = 0;
    await LivekitRoomService.endOtherCalls(channel.guid, earlier.participant);
    await LivekitRoomService.endOtherCalls(second.guid, tied);
    assert.equal(removals.length, 1);
  });

  it("leaves someone in their only call, and a bot in each of its calls", async () => {
    const { second, rooms, enter, told } = await twoCalls();
    const alone = await enter(channel, 1000n);
    await LivekitRoomService.endOtherCalls(channel.guid, alone.participant);
    // a record that still lists them in a room they already left ends nothing
    await storage.channelLive.addUserToChannel(
      second.id,
      second.guid,
      { id: user.id, guid: user.guid, username: user.username, isMuted: false, isDeaf: false, streams: [] },
      server.id,
    );
    await LivekitRoomService.endOtherCalls(channel.guid, alone.participant);
    assert.deepEqual(removals, []);
    assert.deepEqual(told, []);
    const other = await enter(second, 2000n);
    await database.User.update({ isBot: true }, { where: { id: user.id } });
    await LivekitRoomService.endOtherCalls(second.guid, other.participant);
    assert.deepEqual(removals, []);
    assert.equal(rooms.get(channel.guid)!.length, 1);
  });

  it("the reconcile loop keeps only a person's newest call when a join's webhook never arrived", async () => {
    const { second, rooms, enter, told } = await twoCalls();
    await enter(second, 1000n);
    await enter(channel, 2000n);
    await LivekitRoomService.reconcileActiveRooms();
    assert.deepEqual(removals, [{ room: second.guid, identity: user.guid }]);
    assert.equal(rooms.get(channel.guid)!.length, 1);
    assert.deepEqual(
      told.filter(([, event]) => event === SocketEventType.VOICE_DISCONNECTED),
      [[user.id, SocketEventType.VOICE_DISCONNECTED, { channelId: second.id, reason: "joined_elsewhere" }]],
    );
    removals.length = 0;
    await LivekitRoomService.reconcileActiveRooms();
    assert.deepEqual(removals, [], "one call left is left alone");
  });

  it("prepares voice revocation atomically with the caller's credential transaction", async () => {
    await join();
    await assert.rejects(
      database.sequelize.transaction(async (transaction: any) => {
        await LivekitRoomService.prepareUserSessionRevocation(user.id, session.guid, transaction);
        throw new Error("credential transaction rolled back");
      }),
    );
    assert.equal(await database.VoiceEnforcement.count(), 0);
    assert.equal(await database.UserToken.count({ where: { userId: user.id, tokenType: "LIVEKIT" } }), 1);
    assert.equal(removals.length, 0);
    const attempt = await database.sequelize.transaction((transaction: any) =>
      LivekitRoomService.prepareUserSessionRevocation(user.id, session.guid, transaction),
    );
    assert.equal(await database.VoiceEnforcement.count(), 1);
    assert.equal(await database.UserToken.count({ where: { userId: user.id, tokenType: "LIVEKIT" } }), 0);
    assert.equal(removals.length, 0, "external removal waits until after commit");
    assert.equal(await attempt(), true);
    assert.equal(participants.length, 0);
  });
});

const liveUser = (user: { id: number; username: string }, streams: any[] = []) => ({
  id: user.id,
  guid: `guid-${user.id}` as any,
  username: user.username,
  isMuted: false,
  isDeaf: false,
  streams,
});

describe("channel live records", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let owner: any, peer: any, outsider: any, server: any, voice: any, hidden: any;
  let emitted: any[];
  const emitToChannel = SocketService.emitToChannel;

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => httpServer.close());

  beforeEach(async () => {
    owner = await createTestUser("live-owner@test.com");
    peer = await createTestUser("live-peer@test.com");
    outsider = await createTestUser("live-outsider@test.com");
    server = (await ServerService.create({ name: "live records", createdBy: owner.id })).server;
    await ServerMemberService.addMember(server.id, peer.id);
    voice = (await ChannelService.listByServer(server.id)).find((channel: any) => channel.type === "SERVER_VOICE");
    hidden = await ChannelService.create({
      serverId: server.id,
      name: "staff",
      type: "SERVER_VOICE",
      createdBy: owner.id,
    });
    await database.ChannelServerRole.create({
      serverId: server.id,
      channelId: hidden.id,
      roleId: server.defaultRoleId,
      allowPermissionMask: "0",
      denyPermissionMask: combineChannelPermissions("view_channel").toString(),
    });
    await PermissionService.invalidateServerMember(server.id, peer.id);
    emitted = [];
    SocketService.emitToChannel = async (...args) => {
      emitted.push(args);
    };
  });
  afterEach(() => {
    SocketService.emitToChannel = emitToChannel;
  });

  it("a leave observed before a newer presence write cannot erase that write", async () => {
    const live = await storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(owner), server.id);
    assert.equal(await storage.channelLive.removeUserFromChannel(voice.id, owner.id, live.lastUpdated - 1), null);
    assert.equal((await storage.channelLive.getChannelLive(voice.id))?.users.length, 1);
    const removed = await storage.channelLive.removeUserFromChannel(voice.id, owner.id, live.lastUpdated);
    assert.deepEqual(removed?.users, []);
  });

  it("never hands out the call's key or temporary grants", async () => {
    const key = await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id);
    await storage.channelLive.grantTemporaryVoiceAccess(voice.id, voice.guid, server.id, peer.id);
    const joined = await storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(owner), server.id);

    for (const live of [
      joined,
      await storage.channelLive.getChannelLive(voice.id),
      ...(await storage.channelLive.getServerChannelsLive(server.id)),
      await storage.channelLive.addUserMediaStream(voice.id, owner.id, { streamType: "screen", streamData: {} }),
      await storage.channelLive.removeUserFromChannel(voice.id, outsider.id),
    ]) {
      assert.ok(live);
      assert.equal("encryptionKey" in live, false);
      assert.equal("temporaryVoiceAccess" in live, false);
      assert.equal(JSON.stringify(live).includes(key), false);
    }
    // the server itself still has both
    const stored = await storage.channelLive._getChannelLive(voice.id);
    assert.equal(stored?.encryptionKey, key);
    assert.equal(await storage.channelLive.hasTemporaryVoiceAccess(voice.id, peer.id), true);
  });

  it("does not restore a finished call's key when an earlier typing update overlaps clearing", async () => {
    const previousKey = await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id);
    const read = storage.channelLive._getChannelLive;
    let release!: () => void;
    let snapshotReady!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const ready = new Promise<void>((resolve) => (snapshotReady = resolve));
    let holdNextRead = true;
    storage.channelLive._getChannelLive = async function (channelId) {
      const live = await read.call(this, channelId);
      if (channelId === voice.id && holdNextRead) {
        holdNextRead = false;
        snapshotReady();
        await held;
      }
      return live;
    };
    try {
      const typing = storage.channelLive.addTypingUser(
        voice.id,
        { userId: peer.id, userGuid: peer.guid, username: peer.username },
        voice.guid,
        server.id,
      );
      await ready;
      const clearing = storage.channelLive.clearChannelLivekitData(voice.id);
      release();
      await Promise.all([typing, clearing]);

      const stored = await storage.getRedis(`channel_live:${voice.id}`);
      assert.equal("encryptionKey" in stored, false);
      assert.deepEqual(stored.users, []);
      assert.deepEqual(
        stored.typing.map((user: any) => user.userId),
        [peer.id],
      );
      const nextKey = await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id);
      assert.notEqual(nextKey, previousKey);
      assert.equal(await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id), nextKey);
    } finally {
      release();
      storage.channelLive._getChannelLive = read;
    }
  });

  it("keeps one key for a call, apart from its record, and a new one for the next call", async () => {
    const liveKey = `channel_live:${voice.id}`;
    const previousKey = await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id);
    assert.equal(await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id), previousKey);
    assert.equal(await storage.client.get(`channel_voice_key:${voice.id}`), previousKey);
    assert.equal((await storage.client.get(liveKey))?.includes(previousKey), false, "never in the shared record");
    assert.equal((await storage.channelLive._getChannelLive(voice.id))?.encryptionKey, previousKey);

    await storage.channelLive.clearChannelLivekitData(voice.id);
    assert.equal(await storage.client.get(`channel_voice_key:${voice.id}`), null);
    const cleared = await storage.getRedis(liveKey);
    assert.equal("encryptionKey" in cleared, false);
    assert.deepEqual(cleared.users, []);
    assert.deepEqual(cleared.typing, []);
    assert.notEqual(await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id), previousKey);
  });

  it("hands simultaneous token requests the same key", async () => {
    const keys = await Promise.all(
      Array.from({ length: 5 }, () => storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id)),
    );
    assert.equal(new Set(keys).size, 1);
  });

  it("keeps the server's list of live channels alive with every update", async () => {
    await storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(owner), server.id);
    // the list used to keep only the TTL from when the first channel went live
    await storage.client.expire(`server_live:${server.id}:channels`, 1);
    await storage.channelLive.addUserMediaStream(voice.id, owner.id, { streamType: "audio", streamData: {} });
    assert.ok((await storage.client.ttl(`server_live:${server.id}:channels`)) > 60);
    assert.deepEqual(await storage.channelLive.getServerChannels(server.id), [voice.id]);
  });

  it("retains both calls when separate channels update the server's live list concurrently", async () => {
    const write = storage.putRedisTTL;
    const key = `server_live:${server.id}:channels`;
    let release!: () => void;
    let paused!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const ready = new Promise<void>((resolve) => (paused = resolve));
    let holdNextWrite = true;
    storage.putRedisTTL = async function (name, data, ttl) {
      if (name === key && holdNextWrite) {
        holdNextWrite = false;
        paused();
        await held;
      }
      return write.call(this, name, data, ttl);
    };
    let joining: Promise<unknown> | undefined;
    try {
      joining = storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(owner), server.id);
      // Hold a non-atomic list write after its snapshot, while another channel
      // joins. An atomic index update can complete without crossing that boundary.
      await Promise.race([joining, ready]);
      await storage.channelLive.addUserToChannel(hidden.id, hidden.guid, liveUser(peer), server.id);
      release();
      await joining;
      const channels = await storage.channelLive.getServerChannelsLive(server.id);
      assert.deepEqual(new Set(channels.map((live) => live.channelId)), new Set([voice.id, hidden.id]));
      assert.equal(channels.find((live) => live.channelId === voice.id)?.users[0].id, owner.id);
      assert.equal(channels.find((live) => live.channelId === hidden.id)?.users[0].id, peer.id);
    } finally {
      release();
      try {
        await joining;
      } finally {
        storage.putRedisTTL = write;
      }
    }
  });

  it("rebuilds a record that expired under a long call, keeping join order and deafening", async () => {
    await storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(owner), server.id);
    await storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(peer), server.id);
    await storage.channelLive.updateUserState(voice.id, peer.id, { isDeaf: true });

    // the voice server lists them in another order, and the owner is now sharing their screen
    const first = await storage.channelLive.syncUsers(voice.id, voice.guid, server.id, [
      liveUser(peer),
      liveUser(owner, [{ streamType: "screen", streamData: {} }]),
    ]);
    assert.equal(first.changed, true);
    assert.deepEqual(
      first.live.users.map((user) => user.id),
      [owner.id, peer.id],
    );
    assert.equal(first.live.users[1].isDeaf, true);
    assert.deepEqual(first.live.users[0].streams[0].streamType, "screen");

    const again = await storage.channelLive.syncUsers(voice.id, voice.guid, server.id, [
      liveUser(peer),
      liveUser(owner, [{ streamType: "screen", streamData: {} }]),
    ]);
    assert.equal(again.changed, false);

    await storage.deleteRedis(`channel_live:${voice.id}`);
    const rebuilt = await storage.channelLive.syncUsers(voice.id, voice.guid, server.id, [liveUser(peer)]);
    assert.equal(rebuilt.changed, true);
    assert.deepEqual(
      rebuilt.live.users.map((user) => user.id),
      [peer.id],
    );
    assert.equal(rebuilt.live.serverId, server.id);
  });

  it("leaves a record alone when a webhook updated it while the participants were being read", async () => {
    const listedAt = Date.now() - 1000;
    await storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(owner), server.id);
    await storage.client.expire(`channel_live:${voice.id}`, 5);

    const result = await storage.channelLive.syncUsers(voice.id, voice.guid, server.id, [], listedAt);

    assert.equal(result.changed, false);
    assert.deepEqual(
      (await storage.channelLive.getChannelLive(voice.id))?.users.map((user) => user.id),
      [owner.id],
    );
    // still kept from expiring
    assert.ok((await storage.client.ttl(`channel_live:${voice.id}`)) > 60);
  });

  it("the reconcile loop drops someone who left without a webhook and keeps the call alive", async () => {
    await storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(owner), server.id);
    const stale = (await storage.channelLive._getChannelLive(voice.id))!;
    stale.lastUpdated = Date.now() - 1000;
    await storage.putRedisTTL(`channel_live:${voice.id}`, stale, 5);
    const getClient = LivekitRoomService.getClient;
    LivekitRoomService.getClient = () =>
      ({ listRooms: async () => [{ name: voice.guid }], listParticipants: async () => [] }) as any;
    try {
      await LivekitRoomService.reconcileActiveRooms();
    } finally {
      LivekitRoomService.getClient = getClient;
    }
    assert.deepEqual((await storage.channelLive.getChannelLive(voice.id))?.users, []);
    assert.ok((await storage.client.ttl(`channel_live:${voice.id}`)) > 60);
    assert.deepEqual(
      emitted.map(([channelId, event]) => [channelId, event]),
      [[voice.id, SocketEventType.CHANNEL_LIVE_UPDATED]],
    );
  });

  it("maps what the voice server reports onto a participant", () => {
    const user = { id: 7, guid: "user-guid", username: "seven" };
    const live = liveUserFromParticipant(user, {
      tracks: [
        { sid: "TR_mic", source: TrackSource.MICROPHONE, muted: true },
        { sid: "TR_screen", source: TrackSource.SCREEN_SHARE, muted: false },
        { sid: "TR_screen_audio", source: TrackSource.SCREEN_SHARE_AUDIO, muted: false },
      ] as any,
    });
    assert.equal(live.isMuted, true);
    assert.deepEqual(live.streams, [
      { streamType: "audio", streamData: { trackSid: "TR_mic" } },
      { streamType: "screen", streamData: { trackSid: "TR_screen" } },
    ]);
    assert.equal(liveUserFromParticipant(user, { tracks: [] }).isMuted, true);
    // the app their token named; only the mobile app is marked
    assert.equal(liveUserFromParticipant(user, { tracks: [], attributes: { client: "mobile" } }).client, "mobile");
    for (const attributes of [{}, { client: "desktop" }, { client: "Mobile" }, undefined]) {
      assert.equal("client" in liveUserFromParticipant(user, { tracks: [], attributes } as any), false);
    }
  });

  it("reconciling a room brings everyone watching up to date, only when something changed", async () => {
    const ownerRow = await database.User.findByPk(owner.id);
    const participants = [{ identity: ownerRow.guid, sid: "PA_owner", tracks: [] }];
    await LivekitRoomService.syncLiveParticipants(voice.guid, participants as any);
    await LivekitRoomService.syncLiveParticipants(voice.guid, participants as any);
    assert.equal(emitted.length, 1);
    const [channelId, event, payload] = emitted[0];
    assert.equal(channelId, voice.id);
    assert.equal(event, SocketEventType.CHANNEL_LIVE_UPDATED);
    assert.deepEqual(
      payload.channelLive.users.map((user: any) => user.id),
      [owner.id],
    );
    assert.equal("encryptionKey" in payload.channelLive, false);
  });

  it("clears a room that ended without its webhook, but not one that was just joined", async () => {
    await storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(owner), server.id);
    await storage.channelLive.addUserToChannel(hidden.id, hidden.guid, liveUser(owner), server.id);
    const stale = (await storage.channelLive._getChannelLive(voice.id))!;
    stale.lastUpdated = Date.now() - 5 * 60_000;
    await storage.putRedisTTL(`channel_live:${voice.id}`, stale, 60);

    await LivekitRoomService.clearFinishedRooms(new Set());

    assert.deepEqual((await storage.channelLive.getChannelLive(voice.id))?.users, []);
    assert.equal((await storage.channelLive.getChannelLive(hidden.id))?.users.length, 1);
    assert.deepEqual(
      emitted.map(([channelId, event]) => [channelId, event]),
      [[voice.id, SocketEventType.CHANNEL_ROOM_FINISHED]],
    );
  });

  it("lists calls across the user's servers, only in channels they can see", async () => {
    const other = (await ServerService.create({ name: "not theirs", createdBy: outsider.id })).server;
    const otherVoice = (await ChannelService.listByServer(other.id)).find((c: any) => c.type === "SERVER_VOICE");
    await storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(owner), server.id);
    await storage.channelLive.addUserToChannel(hidden.id, hidden.guid, liveUser(owner), server.id);
    await storage.channelLive.addUserToChannel(otherVoice.id, otherVoice.guid, liveUser(outsider), other.id);
    await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, server.id);

    const { res, json } = await apiFetch(baseUrl, "/live/servers", { token: peer.token });
    assert.equal(res.status, 200);
    assert.deepEqual(
      json.channels.map((channel: any) => [channel.channelId, channel.serverId]),
      [[voice.id, server.id]],
    );
    assert.equal("encryptionKey" in json.channels[0], false);

    const ownerView = await apiFetch(baseUrl, "/live/servers", { token: owner.token });
    assert.deepEqual(
      ownerView.json.channels.map((channel: any) => channel.channelId).sort(),
      [voice.id, hidden.id].sort(),
    );

    assert.equal((await apiFetch(baseUrl, "/live/servers")).res.status, 401);
  });
});

describe("call activities", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let admin: any, member: any, other: any, server: any, voice: any;
  let channelEvents: any[], userEvents: any[];
  const emitToChannel = SocketService.emitToChannel;
  const emitToUser = SocketService.emitToUser;
  const emitToUsers = SocketService.emitToUsers;

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => httpServer.close());

  beforeEach(async () => {
    admin = await createTestUser("activity-admin@test.com");
    await UserService.setInstanceRole(admin.id, "ADMIN");
    member = await createTestUser("activity-member@test.com");
    other = await createTestUser("activity-other@test.com");
    server = (await ServerService.create({ name: "activities", createdBy: admin.id })).server;
    await ServerMemberService.addMember(server.id, member.id);
    await ServerMemberService.addMember(server.id, other.id);
    voice = (await ChannelService.listByServer(server.id)).find((channel: any) => channel.type === "SERVER_VOICE");
    channelEvents = [];
    userEvents = [];
    SocketService.emitToChannel = async (...args) => {
      channelEvents.push(args);
    };
    SocketService.emitToUser = async (...args) => {
      userEvents.push(args);
    };
    SocketService.emitToUsers = (userIds, event, data) => {
      for (const userId of userIds) userEvents.push([userId, event, data]);
    };
  });
  afterEach(async () => {
    SocketService.emitToChannel = emitToChannel;
    SocketService.emitToUser = emitToUser;
    SocketService.emitToUsers = emitToUsers;
    // the frame origins are cached in memory, past the database being rebuilt
    await database.Activity.destroy({ where: {} });
    await ActivityService.refreshFrameOrigins();
  });

  const call = (user: any, path: string, method = "GET", body?: unknown) =>
    apiFetch(baseUrl, path, { method, token: user.token, body });
  const joinCall = (user: any) => storage.channelLive.addUserToChannel(voice.id, voice.guid, liveUser(user), server.id);
  const sessionEvents = () =>
    channelEvents
      .filter(([, event]) => event === SocketEventType.ACTIVITY_SESSION_UPDATED)
      .map(([channelId, , payload]) => [channelId, payload.session?.participantIds ?? null]);

  it("is a catalog admins keep of https pages on other sites, which the page's frame-src follows", async () => {
    const created = await call(admin, "/activity", "POST", {
      name: " Chess ",
      url: "https://chess.example.org/play#lobby",
      description: "Two players",
    });
    assert.equal(created.res.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.activity.name, "Chess");
    assert.equal(created.json.activity.url, "https://chess.example.org/play");
    // being built on this machine
    assert.equal(
      (await call(admin, "/activity", "POST", { name: "Mine", url: "http://localhost:5173" })).res.status,
      201,
    );

    assert.equal((await call(member, "/activity", "POST", { name: "Mine", url: "https://x.example" })).res.status, 403);
    for (const url of [
      "http://chess.example.org",
      "javascript:alert(1)",
      "https://user:secret@chess.example.org",
      "https://test.example.test/activity",
      "not a url",
      "",
    ]) {
      const refused = await call(admin, "/activity", "POST", { name: "Bad", url });
      assert.equal(refused.res.status, 400, url);
      assert.equal(refused.json.error.code, "invalid_parameters");
    }

    const listed = await call(member, "/activity");
    assert.deepEqual(
      listed.json.activities.map((activity: any) => activity.name),
      ["Chess", "Mine"],
    );
    const policy = (await apiFetch(baseUrl, "/instance")).res.headers.get("content-security-policy") ?? "";
    assert.match(policy, /frame-src 'self' http:\/\/localhost:5173 https:\/\/chess\.example\.org;/);

    const id = created.json.activity.id;
    const renamed = await call(admin, `/activity/${id}`, "PATCH", { name: "Chess 960", description: "" });
    assert.equal(renamed.json.activity.name, "Chess 960");
    assert.equal(renamed.json.activity.description, null);
    assert.equal((await call(member, `/activity/${id}`, "DELETE")).res.status, 403);
    assert.equal((await call(admin, `/activity/${id}`, "DELETE")).res.status, 200);
    assert.equal((await call(admin, `/activity/${id}`, "DELETE")).res.status, 404);
    const after = (await apiFetch(baseUrl, "/instance")).res.headers.get("content-security-policy") ?? "";
    assert.doesNotMatch(after, /chess\.example\.org/);
  });

  it("serves the advertised catalog and registers a GitHub Pages activity", async () => {
    const details = await apiFetch(baseUrl, "/instance");
    assert.equal(details.json.instanceDetails.activities, true);
    const empty = await call(admin, "/activity");
    assert.equal(empty.res.status, 200);
    assert.deepEqual(empty.json.activities, []);

    const url = "https://celzor.github.io/refract-tack-toe/";
    const created = await call(admin, "/activity", "POST", { name: "Refract Tac Toe", url });
    assert.equal(created.res.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.activity.url, url);
    const listed = await call(member, "/activity");
    assert.equal(listed.res.status, 200);
    assert.deepEqual(listed.json.activities, [created.json.activity]);
  });

  it("serves the activities packaged with Refract to be framed, and installs only those from its own site", async () => {
    const listed = await call(admin, "/activity/packaged");
    assert.equal(listed.res.status, 200);
    const basic = listed.json.activities.find((activity: any) => activity.id === "basic");
    assert.equal(basic.url, "https://test.example.test/activities/basic/");
    assert.equal((await call(member, "/activity/packaged")).res.status, 403);

    const installed = await call(admin, "/activity", "POST", { name: basic.name, url: basic.url });
    assert.equal(installed.res.status, 201, JSON.stringify(installed.json));
    // the instance's own site is in the frame-src as 'self' already
    const policy = (await apiFetch(baseUrl, "/instance")).res.headers.get("content-security-policy") ?? "";
    assert.doesNotMatch(policy, /frame-src[^;]*test\.example\.test/);
    for (const url of [
      "https://test.example.test/activities/nothing-here/",
      "https://test.example.test/api/v1/user/me",
    ]) {
      assert.equal((await call(admin, "/activity", "POST", { name: "Not packaged", url })).res.status, 400, url);
    }

    // framed by the app, so no frame header; open to an opaque origin's module scripts, and sandboxed
    // to one even when visited on its own
    const site = baseUrl.replace(/\/api\/v1$/, "");
    const page = await fetch(`${site}/activities/basic/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("access-control-allow-origin"), "*");
    assert.equal(page.headers.get("x-frame-options"), null);
    assert.equal(
      page.headers.get("content-security-policy"),
      "sandbox allow-scripts allow-forms allow-pointer-lock allow-popups",
    );
    // never cached, and nothing to revalidate: a stale copy is replaced whole, not kept by a 304
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.equal(page.headers.get("etag"), null);
    assert.equal(page.headers.get("last-modified"), null);
    const revalidated = await fetch(`${site}/activities/basic/`, {
      headers: { "If-None-Match": 'W/"stale"', "If-Modified-Since": new Date().toUTCString() },
    });
    assert.equal(revalidated.status, 200);
    assert.match(await revalidated.text(), /connectToRefract/);
    const client = await fetch(`${site}/activities/refract-activity.js`);
    assert.equal(client.status, 200);
    assert.match(await client.text(), /export function connectToRefract/);
    // the template the packaged ones link, as a stylesheet an opaque origin may load
    const template = await fetch(`${site}/activities/refract-activity.css`);
    assert.equal(template.status, 200);
    assert.match(template.headers.get("content-type") ?? "", /^text\/css/);
    assert.equal(template.headers.get("access-control-allow-origin"), "*");
    assert.equal((await fetch(`${site}/activities/nothing-here/`)).status, 404);
  });

  it("is opened by someone in the call, joined by others there, and ends when the last leaves", async () => {
    const chess = await ActivityService.create({ name: "Chess", url: "https://chess.example.org" }, admin.id);
    const sessionPath = `/activity/channel/${voice.id}`;

    const outside = await call(member, sessionPath, "POST", { activityId: chess.id });
    assert.equal(outside.json.error.code, "not_in_call");
    await joinCall(member);
    assert.equal((await call(member, sessionPath, "POST", { activityId: 9999 })).json.error.code, "activity_not_found");
    const started = await call(member, sessionPath, "POST", { activityId: chess.id });
    assert.equal(started.res.status, 200, JSON.stringify(started.json));
    const sessionId = started.json.session.id;
    assert.deepEqual(started.json.session.participantIds, [member.id]);

    assert.equal((await call(other, `${sessionPath}/join`, "POST")).json.error.code, "not_in_call");
    await joinCall(other);
    // starting the one already open joins it
    const joined = await call(other, sessionPath, "POST", { activityId: chess.id });
    assert.equal(joined.json.session.id, sessionId);
    assert.deepEqual(joined.json.session.participantIds, [member.id, other.id]);
    assert.deepEqual((await call(other, sessionPath)).json.session.participantIds, [member.id, other.id]);

    // only whoever started it, or someone who can move members, ends it for everyone
    const blocked = await call(other, sessionPath, "DELETE");
    assert.equal(blocked.res.status, 403);
    const other2 = await ActivityService.create({ name: "Board", url: "https://board.example.org" }, admin.id);
    assert.equal(
      (await call(other, sessionPath, "POST", { activityId: other2.id })).json.error.code,
      "activity_in_progress",
    );

    // what one copy sends reaches the others in it, and nobody else
    assert.equal(
      await ActivityService.relay(member.id, { channelId: voice.id, sessionId, data: { move: "e4" } }),
      null,
    );
    assert.deepEqual(userEvents, [
      [
        other.id,
        SocketEventType.ACTIVITY_MESSAGE,
        { channelId: voice.id, sessionId, fromUserId: member.id, data: { move: "e4" } },
      ],
    ]);
    for (const [userId, payload] of [
      [admin.id, { channelId: voice.id, sessionId, data: 1 }],
      [member.id, { channelId: voice.id, sessionId: "an old one", data: 1 }],
      [member.id, { channelId: voice.id, sessionId, data: "x".repeat(20_000) }],
      [member.id, { channelId: voice.id, sessionId, data: 1, to: ["everyone"] }],
      [member.id, "not a message"],
    ] as const) {
      assert.equal(
        typeof (await ActivityService.relay(userId as number, payload)),
        "string",
        JSON.stringify(payload).slice(0, 80),
      );
    }
    assert.equal(userEvents.length, 1);

    await call(other, `${sessionPath}/leave`, "POST");
    const last = await call(member, `${sessionPath}/leave`, "POST");
    assert.equal(last.json.session, null);
    assert.equal((await call(member, sessionPath)).json.session, null);
    assert.deepEqual(sessionEvents(), [
      [voice.id, [member.id]],
      [voice.id, [member.id, other.id]],
      [voice.id, [member.id]],
      [voice.id, null],
    ]);
  });

  it("is refreshed by an admin after its page changed, and every call with it open loads it again", async () => {
    const chess = await ActivityService.create({ name: "Chess", url: "https://me.github.io/chess/" }, admin.id);
    assert.equal(chess.revision, 0);
    await joinCall(member);
    const opened: any = await ActivityService.start(voice.id, member.id, chess.id);

    assert.equal((await call(member, `/activity/${chess.id}/refresh`, "POST")).res.status, 403);
    assert.equal((await call(admin, "/activity/9999/refresh", "POST")).json.error.code, "activity_not_found");
    const refreshed = await call(admin, `/activity/${chess.id}/refresh`, "POST");
    assert.equal(refreshed.res.status, 200, JSON.stringify(refreshed.json));
    assert.equal(refreshed.json.activity.revision, 1);
    assert.equal((await call(admin, `/activity/${chess.id}/refresh`, "POST")).json.activity.revision, 2);

    // the same session, its people and all, with the page as it is now
    const session = await ActivityService.getSession(voice.id);
    assert.equal(session?.id, opened.id);
    assert.equal(session?.activity.revision, 2);
    const announced = channelEvents.filter(([, event]) => event === SocketEventType.ACTIVITY_SESSION_UPDATED);
    assert.deepEqual(
      announced.map(([, , payload]) => payload.session.activity.revision),
      [0, 1, 2],
    );
    assert.equal((await call(member, "/activity")).json.activities[0].revision, 2);
  });

  it("follows the call: leaving it drops you, and the activity leaving the catalog closes it", async () => {
    const chess = await ActivityService.create({ name: "Chess", url: "https://chess.example.org" }, admin.id);
    await joinCall(member);
    await joinCall(other);
    await ActivityService.start(voice.id, member.id, chess.id);
    await ActivityService.join(voice.id, other.id);

    await storage.channelLive.removeUserFromChannel(voice.id, member.id);
    assert.deepEqual((await ActivityService.getSession(voice.id))?.participantIds, [other.id]);
    // the server owner may end it, or replace it, without having started it
    await joinCall(admin);
    const board = await ActivityService.create({ name: "Board", url: "https://board.example.org" }, admin.id);
    const replaced: any = await ActivityService.start(voice.id, admin.id, board.id);
    assert.equal(replaced.activity.name, "Board");

    await ActivityService.remove(board.id);
    assert.equal(await ActivityService.getSession(voice.id), null);
    assert.deepEqual(sessionEvents().at(-1), [voice.id, null]);
  });
});
