import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import jwt from "jsonwebtoken";

import {
  CLIENT_KIND_ATTRIBUTE,
  CLIENT_KIND_HEADER,
  ENTRANCE_SOUND_ATTRIBUTE,
  SocketEventType,
  combineChannelPermissions,
} from "@refract-chat/sdk";

import database from "../../models";
import storage from "../../src/redis/redis";
import ServerService from "../../src/services/server";
import ServerMemberService from "../../src/services/serverMember";
import ChannelService from "../../src/services/channel";
import ChannelRoleService from "../../src/services/channelRole";
import PermissionService from "../../src/services/permission";
import { generateGuid } from "../../src/lib/utils";
import TokenService from "../../src/services/token";
import LivekitRoomService from "../../src/services/livekitRoom";
import SocketService from "../../src/services/socket";
import FederationShadows from "../../src/federation/shadows";
import FederationServers from "../../src/federation/servers";
import FederationVoice from "../../src/federation/voice";
import { apiFetch, befriend, createTestServer, createTestUser } from "../helpers";
import InstanceRegistry from "../../src/federation/registry";
import {
  FakeInstance,
  captureFederation,
  enableFederation,
  remoteServerSnapshot,
  resetFederationStubs,
  stubWellKnownFetches,
  wellKnown,
} from "./fixtures";

let httpServer: http.Server;
let baseUrl: string;
let origin: string;
let remote: FakeInstance;
let alice: { id: number; guid: string; username: string; token: string };
let aliceGuid: string;

/** A participant as LiveKit would report someone who joined with this token. */
function participantFor(token: string, identity: string): any {
  const payload = jwt.verify(token, process.env.LIVEKIT_API_SECRET!) as any;
  return {
    identity,
    metadata: payload.metadata,
    permission: {
      canSubscribe: false,
      canPublish: false,
      canPublishData: false,
      canUpdateMetadata: false,
      canPublishSources: [],
    },
  };
}

describe("federation: calls", () => {
  const getClient = LivekitRoomService.getClient;
  const emitToChannelExcept = SocketService.emitToChannelExcept;

  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser(`fed-voice-${Date.now()}@test.com`);
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
    // LiveKit itself is not running; nothing here needs more of it than this
    LivekitRoomService.getClient = () =>
      ({
        getParticipant: async () => {
          throw Object.assign(new Error("missing"), { code: "not_found" });
        },
        updateParticipant: async (_room: string, _identity: string, options: any) => options,
        removeParticipant: async () => undefined,
        listParticipants: async () => [],
        listRooms: async () => [],
        deleteRoom: async () => undefined,
      }) as any;
  });

  afterEach(() => {
    resetFederationStubs();
    LivekitRoomService.getClient = getClient;
    SocketService.emitToChannelExcept = emitToChannelExcept;
  });

  after(() => {
    httpServer.close();
  });

  describe("in a channel we own", () => {
    let voice: any;
    let bob: ReturnType<FakeInstance["user"]>;
    let bobId: number;

    beforeEach(async () => {
      bob = remote.user("bob");
      const created = await ServerService.create({ name: "calls", createdBy: alice.id });
      bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
      await ServerMemberService.addMember(created.server.id, bobId);
      voice = (await ChannelService.listByServer(created.server.id)).find(
        (channel: any) => channel.type === "SERVER_VOICE",
      );
    });

    it("gives someone from elsewhere a token for our LiveKit, which lets them in", async () => {
      const res = await remote.send(origin, "POST", "/voice/token", { channelGuid: voice.guid }, { actor: bob.guid });
      assert.equal(res.res.status, 200, JSON.stringify(res.json));
      assert.equal(res.json.serverUrl, process.env.LIVEKIT_PUBLIC_URL);
      assert.equal(typeof res.json.participantToken, "string");

      const parent = await database.UserToken.findOne({ where: { userId: bobId, tokenType: "FEDERATED" } });
      assert.ok(parent);
      const participant = participantFor(res.json.participantToken, bob.guid);
      assert.equal(await LivekitRoomService.enforceParticipant(voice.guid, participant), true);
    });

    it("never lets a local account's voice hang from a federated parent", async () => {
      const parent = await TokenService.federatedVoiceParent(alice.id);
      const issued = await TokenService.generateLivekitToken(
        alice.id,
        aliceGuid,
        voice.id,
        voice.guid,
        alice.username,
        parent,
      );
      assert.ok(issued);
      assert.equal(
        await LivekitRoomService.enforceParticipant(voice.guid, participantFor(issued.token, aliceGuid)),
        false,
      );
    });

    it("attests a visitor's chosen host sound and preserves their mobile client kind", async () => {
      const sound = await database.ServerSound.create({
        guid: generateGuid("sound"),
        serverId: voice.serverId,
        name: "Visitor entrance",
        mediaId: 1,
        durationMs: 1000,
      });
      const result = await remote.send(
        origin,
        "POST",
        "/voice/token",
        {
          channelGuid: voice.guid,
          entranceSoundId: sound.id,
          client: "mobile",
        },
        { actor: bob.guid },
      );
      assert.equal(result.res.status, 200, JSON.stringify(result.json));
      const token = jwt.verify(result.json.participantToken, process.env.LIVEKIT_API_SECRET!) as any;
      assert.equal(token.attributes[ENTRANCE_SOUND_ATTRIBUTE], String(sound.id));
      assert.equal(token.attributes[CLIENT_KIND_ATTRIBUTE], "mobile");
      assert.equal(
        (await database.User.findByPk(bobId)).preferences,
        null,
        "the choice isn't copied into the remote profile",
      );
    });

    it("omits deleted and other-server visitor entrances, and checks soundboard permissions", async () => {
      const sound = await database.ServerSound.create({
        guid: generateGuid("sound"),
        serverId: voice.serverId,
        name: "Visitor entrance",
        mediaId: 1,
        durationMs: 1000,
      });
      const entrance = async () => {
        const result = await remote.send(
          origin,
          "POST",
          "/voice/token",
          {
            channelGuid: voice.guid,
            entranceSoundId: sound.id,
          },
          { actor: bob.guid },
        );
        assert.equal(result.res.status, 200, JSON.stringify(result.json));
        const token = jwt.verify(result.json.participantToken, process.env.LIVEKIT_API_SECRET!) as any;
        return token.attributes[ENTRANCE_SOUND_ATTRIBUTE];
      };
      const role = await database.ServerRole.findOne({ where: { serverId: voice.serverId, systemKey: "member" } });
      for (const permission of ["speak", "use_soundboard"] as const) {
        await ChannelRoleService.setOverride(
          voice.serverId,
          voice.id,
          role.id,
          0n,
          combineChannelPermissions(permission),
        );
        await PermissionService.invalidateChannelPermissions(voice.serverId, voice.id);
        assert.equal(await entrance(), undefined, permission);
      }
      await ChannelRoleService.setOverride(voice.serverId, voice.id, role.id, 0n, 0n);
      await PermissionService.invalidateChannelPermissions(voice.serverId, voice.id);
      assert.equal(await entrance(), String(sound.id));
      await sound.update({ serverId: voice.serverId + 1 });
      assert.equal(await entrance(), undefined, "another server's sound must never be attested");
      await sound.destroy();
      assert.equal(await entrance(), undefined, "a deleted sound doesn't prevent joining");
    });

    it("refuses people who aren't in the server", async () => {
      const stranger = remote.user("mallory");
      captureFederation(() => ({ success: true, user: stranger }));
      const res = await remote.send(
        origin,
        "POST",
        "/voice/token",
        { channelGuid: voice.guid },
        { actor: stranger.guid },
      );
      assert.equal(res.res.status, 404);
    });

    it("updates only the signed actor's AFK status and publishes it without private room data", async () => {
      const { delivered } = captureFederation();
      LivekitRoomService.getClient = () =>
        ({
          getParticipant: async (room: string, identity: string) => {
            assert.equal(room, voice.guid);
            assert.equal(identity, bob.guid);
            return { identity, tracks: [] };
          },
        }) as any;
      await storage.channelLive.getOrGenerateEncryptionKey(voice.id, voice.guid, voice.serverId);
      const result = await remote.send(
        origin,
        "POST",
        "/voice/afk",
        { channelGuid: voice.guid, isAfk: true, userId: alice.id },
        { actor: bob.guid },
      );
      assert.equal(result.res.status, 200, JSON.stringify(result.json));
      assert.equal(result.json.isAfk, true);
      const live = await storage.channelLive.getChannelLive(voice.id);
      assert.deepEqual(
        live?.users.map((user) => [user.id, user.isAfk]),
        [[bobId, true]],
      );
      assert.equal("encryptionKey" in live!, false);
      const update = delivered.find((entry) => entry.activity.type === "channel.live.updated");
      assert.equal(update?.domain, "remote.example");
      const payload = (update!.activity.payload as any).live;
      assert.deepEqual(
        payload.users.map((user: any) => [user.userGuid, user.isAfk]),
        [[bob.guid, true]],
      );
      assert.equal("encryptionKey" in payload, false);
    });

    it("refuses AFK requests without an actor, for another instance's actor, for outsiders, or outside the call", async () => {
      const body = { channelGuid: voice.guid, isAfk: true };
      assert.equal((await remote.send(origin, "POST", "/voice/afk", body)).res.status, 403);
      assert.equal((await remote.send(origin, "POST", "/voice/afk", body, { actor: aliceGuid })).res.status, 401);
      const stranger = remote.user("mallory");
      await FederationShadows.upsertUser(remote.row, stranger);
      assert.equal((await remote.send(origin, "POST", "/voice/afk", body, { actor: stranger.guid })).res.status, 403);
      assert.equal((await remote.send(origin, "POST", "/voice/afk", body, { actor: bob.guid })).res.status, 403);
      assert.equal(await storage.channelLive.getChannelLive(voice.id), null);
    });

    it("publishes deafen as muted for the signed actor and rejects replaced connections", async () => {
      const { delivered } = captureFederation();
      LivekitRoomService.getClient = () =>
        ({ getParticipant: async () => ({ identity: bob.guid, sid: "PA_bob", tracks: [] }) }) as any;
      const body = { channelGuid: voice.guid, isMuted: false, isDeaf: true, participantSid: "PA_bob" };
      const result = await remote.send(origin, "POST", "/voice/state", body, { actor: bob.guid });
      assert.equal(result.res.status, 200, JSON.stringify(result.json));
      assert.deepEqual(result.json, { isMuted: true, isDeaf: true });
      const update = delivered.find((entry) => entry.activity.type === "channel.live.updated");
      assert.deepEqual(
        (update!.activity.payload as any).live.users.map((user: any) => [user.userGuid, user.isMuted, user.isDeaf]),
        [[bob.guid, true, true]],
      );
      assert.equal((await remote.send(origin, "POST", "/voice/state", body)).res.status, 403);
      assert.equal(
        (await remote.send(origin, "POST", "/voice/state", { ...body, participantSid: "PA_old" }, { actor: bob.guid }))
          .res.status,
        403,
      );
    });

    it("includes the configured AFK timer in server snapshots", async () => {
      await database.Server.update(
        { config: JSON.stringify({ afkTimeoutSeconds: 900 }) },
        { where: { id: voice.serverId } },
      );
      const snapshot = await FederationServers.buildSnapshot(voice.serverId, remote.row.baseUrl);
      assert.equal(snapshot?.server.afkTimeoutSeconds, 900);
    });

    it("tells their instance who is in the call", async () => {
      const { delivered } = captureFederation();
      const { live } = await storage.channelLive.syncUsers(voice.id, voice.guid, voice.serverId, [
        { id: bobId, guid: bob.guid, username: "bob@remote.example", isMuted: false, isDeaf: false, streams: [] },
      ]);
      await SocketService.emitToChannel(voice.id, SocketEventType.CHANNEL_LIVE_UPDATED, {
        channelId: voice.id,
        channelGuid: voice.guid,
        channelLive: live,
      });
      const update = delivered.find((entry) => entry.activity.type === "channel.live.updated");
      assert.equal(update?.domain, "remote.example");
      assert.deepEqual(
        (update!.activity.payload as any).live.users.map((user: any) => user.userGuid),
        [bob.guid],
      );
    });

    it("sends their instance who is in a call again while it goes on unchanged, a few minutes apart", async () => {
      const { delivered } = captureFederation();
      const rosters = () =>
        delivered
          .filter((entry) => entry.activity.type === "channel.live.updated")
          .map((entry) => (entry.activity.payload as any).live);
      // as the reconcile loop reads the room every few seconds
      const inRoom: any[] = [{ identity: bob.guid, tracks: [], attributes: {} }];
      await LivekitRoomService.syncLiveParticipants(voice.guid, inRoom);
      assert.equal(rosters().length, 1, "bob joining is a change, and is sent");
      await LivekitRoomService.syncLiveParticipants(voice.guid, inRoom);
      await LivekitRoomService.syncLiveParticipants(voice.guid, inRoom);
      assert.equal(rosters().length, 1, "nothing changed, and it was only just sent");

      // a copy of the roster lasts 15 minutes there; a quiet call must not empty on their side
      await storage.federation.releaseThrottle(`live-reannounce:${voice.guid}`);
      await LivekitRoomService.syncLiveParticipants(voice.guid, inRoom);
      await LivekitRoomService.syncLiveParticipants(voice.guid, inRoom);
      const [first, again] = rosters();
      assert.equal(rosters().length, 2, "once the window has passed, and once only");
      assert.equal(delivered.at(-1)!.domain, "remote.example");
      assert.deepEqual(
        again.users.map((user: any) => user.userGuid),
        [bob.guid],
      );
      // newer than the last, so their copy takes it and lives on
      assert.ok(again.version > first.version);

      // an empty room has nobody to list again
      await LivekitRoomService.syncLiveParticipants(voice.guid, []);
      const emptied = rosters().length;
      await storage.federation.releaseThrottle(`live-reannounce:${voice.guid}`);
      await LivekitRoomService.syncLiveParticipants(voice.guid, []);
      assert.equal(rosters().length, emptied);
    });
  });

  it("rings the instances of the others in a conversation we own", async () => {
    const bob = remote.user("bob");
    const bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
    const dm = await ChannelService.createPrivateChannel([alice.id, bobId]);
    const { delivered } = captureFederation();
    const res = await apiFetch(baseUrl, `/livekit/token/${dm.id}`, { token: alice.token });
    assert.equal(res.res.status, 200, JSON.stringify(res.json));
    const ring = delivered.find((entry) => entry.activity.type === "channel.call.ringing");
    assert.equal(ring?.domain, "remote.example");
    assert.equal((ring!.activity.payload as any).caller.guid, aliceGuid);
  });

  describe("in a channel another instance owns", () => {
    let snapshot: ReturnType<typeof remoteServerSnapshot>;
    let bob: ReturnType<FakeInstance["user"]>;
    let voiceCopy: any;

    beforeEach(async () => {
      bob = remote.user("bob");
      snapshot = remoteServerSnapshot(bob, { guid: aliceGuid, username: alice.username });
      // as if alice had joined it through us
      await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
      voiceCopy = await database.Channel.findOne({ where: { guid: snapshot.channels[1].guid } });
    });

    function roster(
      version = Date.now(),
      users = [{ userGuid: bob.guid, username: "bob", isMuted: true, isDeaf: false, isAfk: false, streams: [] }],
    ) {
      return { channels: [{ channelGuid: voiceCopy.guid, live: { version, users } }], users: [bob] };
    }
    // as if the refresh window had passed
    const windowPassed = () => storage.federation.releaseThrottle(`server-live:${voiceCopy.serverId}:${alice.id}`);
    /** Viewing answers from what is held and refreshes behind it: the view after that refresh, as sockets deliver it. */
    const viewServerLive = async () => {
      const view = () => apiFetch(baseUrl, `/live/server/${voiceCopy.serverId}`, { token: alice.token });
      await view();
      await FederationVoice.refreshServerLive(voiceCopy.serverId, alice.id);
      return view();
    };

    it("loads federated voice members while viewing a server without requesting a call token", async () => {
      const { requests } = captureFederation(() => roster());
      const bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
      await viewServerLive();
      for (const path of [`/live/server/${voiceCopy.serverId}`, "/live/servers", `/live/channel/${voiceCopy.id}`]) {
        const result = await apiFetch(baseUrl, path, { token: alice.token });
        assert.equal(result.res.status, 200, JSON.stringify(result.json));
        const live = result.json.channels.find((entry: any) => entry.channelId === voiceCopy.id);
        assert.equal(live.serverId, voiceCopy.serverId);
        assert.deepEqual(
          live.users.map((user: any) => [user.id, user.guid, user.isMuted]),
          [[bobId, bob.guid, true]],
        );
        assert.equal("encryptionKey" in live, false);
      }
      // asked once, however many views: the owner pushes changes, and this only catches up
      assert.equal(requests.length, 1);
      assert.ok(
        requests.every(
          (request) =>
            request.method === "GET" && request.path === `/servers/${encodeURIComponent(snapshot.server.guid)}/live`,
        ),
      );
      assert.equal(await database.UserToken.count({ where: { tokenType: "LIVEKIT" } }), 0);
    });

    it("clears a missed leave when the owner reports an empty voice channel", async () => {
      const version = Date.now();
      let answer = roster(version);
      captureFederation(() => answer);
      await FederationVoice.refreshServerLive(voiceCopy.serverId, alice.id);
      assert.equal((await storage.channelLive.getChannelLive(voiceCopy.id))?.users.length, 1);
      answer = roster(version + 1, []);
      await windowPassed();
      const result = await viewServerLive();
      assert.equal(result.res.status, 200);
      assert.deepEqual(result.json.channels.find((entry: any) => entry.channelId === voiceCopy.id).users, []);
    });

    it("restores an expired roster even when the owner's version has not changed", async () => {
      const answer = roster();
      captureFederation(() => answer);
      await FederationVoice.refreshServerLive(voiceCopy.serverId, alice.id);
      await storage.deleteRedis(`channel_live:${voiceCopy.id}`);
      await storage.deleteRedis(`server_live:${voiceCopy.serverId}:channels`);
      assert.equal(await storage.channelLive.getChannelLive(voiceCopy.id), null);
      // a roster outlives the refresh window, so one that expired is asked for again
      await windowPassed();
      const result = await viewServerLive();
      assert.equal(result.res.status, 200);
      assert.deepEqual(
        result.json.channels.map((entry: any) => entry.users.map((user: any) => user.guid)),
        [[bob.guid]],
      );
    });

    it("repairs participants whose voice event preceded their user snapshot at the same version", async () => {
      const newcomer = remote.user("newcomer");
      const answer = roster(Date.now(), [
        {
          userGuid: newcomer.guid,
          username: newcomer.username,
          isMuted: false,
          isDeaf: false,
          isAfk: false,
          streams: [],
        },
      ]);
      answer.users = [newcomer];
      // their instance doesn't say who they are just then
      captureFederation(() => {
        throw new Error("unreachable");
      });
      await FederationVoice.applyLive(remote.row, voiceCopy.guid, answer.channels[0].live);
      assert.deepEqual((await storage.channelLive.getChannelLive(voiceCopy.id))?.users, []);
      captureFederation(() => answer);
      const result = await viewServerLive();
      const copy = await database.User.findOne({ where: { guid: newcomer.guid } });
      assert.ok(copy);
      assert.deepEqual(
        result.json.channels[0].users.map((user: any) => [user.id, user.guid]),
        [[copy.id, newcomer.guid]],
      );
    });

    it("lists someone a pushed roster names before their member list arrives, asking their instance who they are", async () => {
      const newcomer = remote.user("newcomer");
      const { requests } = captureFederation((domain, method, path) => {
        assert.equal(`${domain} ${method} ${path}`, `remote.example GET /users/${encodeURIComponent(newcomer.guid)}`);
        return { user: newcomer };
      });
      const live = {
        version: Date.now(),
        users: [
          { userGuid: bob.guid, username: "bob", isMuted: true, isDeaf: false, isAfk: false, streams: [] },
          { userGuid: newcomer.guid, username: "newcomer", isMuted: false, isDeaf: false, isAfk: false, streams: [] },
        ],
      };
      await FederationVoice.applyLive(remote.row, voiceCopy.guid, live);
      const copy = await database.User.findOne({ where: { guid: newcomer.guid } });
      assert.ok(copy, "a copy of them is made from what their instance says");
      assert.deepEqual(
        (await storage.channelLive.getChannelLive(voiceCopy.id))?.users.map((user) => user.guid),
        [bob.guid, newcomer.guid],
      );
      // asked once: bob is already known, and so is the newcomer from here on
      await FederationVoice.applyLive(remote.row, voiceCopy.guid, { ...live, version: live.version + 1 });
      assert.equal(requests.length, 1);
    });

    it("returns startup live data without waiting for an unavailable federated owner", async () => {
      const answer = roster();
      await FederationVoice.applyLive(remote.row, voiceCopy.guid, answer.channels[0].live);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      captureFederation(async () => {
        await gate;
        return roster(answer.channels[0].live.version + 1, []);
      });
      try {
        // This response must complete while the owner request remains blocked.
        const result = await apiFetch(baseUrl, "/live/servers", { token: alice.token });
        assert.equal(result.res.status, 200);
        assert.equal(result.json.channels[0].users[0].guid, bob.guid);
        assert.equal((await storage.channelLive.getChannelLive(voiceCopy.id))?.users.length, 1);
      } finally {
        const pending = FederationVoice.refreshServerLive(voiceCopy.serverId, alice.id);
        release();
        await pending;
      }
      assert.deepEqual((await storage.channelLive.getChannelLive(voiceCopy.id))?.users, []);
    });

    it("shares simultaneous server presence refreshes", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { requests } = captureFederation(async () => {
        await gate;
        return roster();
      });
      const first = FederationVoice.refreshServerLive(voiceCopy.serverId, alice.id);
      const second = FederationVoice.refreshServerLive(voiceCopy.serverId, alice.id);
      assert.equal(first, second);
      release();
      await Promise.all([first, second]);
      assert.equal(requests.length, 1);
    });

    it("keeps a newer pushed roster when an older refresh finishes later", async () => {
      const version = Date.now();
      captureFederation(async () => {
        await FederationVoice.applyLive(remote.row, voiceCopy.guid, roster(version + 1, []).channels[0].live);
        return roster(version);
      });
      await FederationVoice.refreshServerLive(voiceCopy.serverId, alice.id);
      assert.deepEqual((await storage.channelLive.getChannelLive(voiceCopy.id))?.users, []);
    });

    it("keeps cached voice members if the owner is unavailable, and retries once the window passes", async () => {
      const answer = roster();
      await FederationVoice.applyLive(remote.row, voiceCopy.guid, answer.channels[0].live);
      const { requests } = captureFederation(() => {
        if (requests.length === 1) throw new Error("owner unavailable");
        return roster(answer.channels[0].live.version + 1, []);
      });
      const first = await viewServerLive();
      assert.equal(first.res.status, 200);
      assert.equal(first.json.channels[0].users.length, 1);
      // a down owner is not asked again on every view
      const again = await viewServerLive();
      assert.equal(again.json.channels[0].users.length, 1);
      assert.equal(requests.length, 1);
      // but within the minute, not a whole window later: the copy of a roster barely outlives one
      const wait = await storage.client.ttl(`federation:throttle:server-live:${voiceCopy.serverId}:${alice.id}`);
      assert.ok(wait > 0 && wait <= 60, `asked again in ${wait}s`);
      await windowPassed();
      const next = await viewServerLive();
      assert.equal(next.res.status, 200);
      assert.deepEqual(next.json.channels[0].users, []);
      assert.equal(requests.length, 2);
    });

    it("does not request federated presence for a nonmember", async () => {
      const outsider = await createTestUser(`voice-observer-${Date.now()}@test.com`);
      const { requests } = captureFederation(() => roster());
      const result = await apiFetch(baseUrl, `/live/server/${voiceCopy.serverId}`, { token: outsider.token });
      assert.equal(result.res.status, 403);
      assert.equal(requests.length, 0);
    });

    it("asks the owner for a token, and hands back its LiveKit", async () => {
      const { requests } = captureFederation(() => ({
        success: true,
        participantToken: "remote-token",
        serverUrl: "wss://livekit.remote.example",
        roomName: voiceCopy.guid,
        encryptionKey: "key",
      }));
      const res = await apiFetch(baseUrl, `/livekit/token/${voiceCopy.id}`, { token: alice.token });
      assert.equal(res.res.status, 200, JSON.stringify(res.json));
      assert.deepEqual(
        [res.json.participantToken, res.json.serverUrl, res.json.encryptionKey],
        ["remote-token", "wss://livekit.remote.example", "key"],
      );
      assert.equal(requests[0].path, "/voice/token");
      assert.equal(requests[0].options.actor, aliceGuid);
      assert.equal(requests[0].options.body.channelGuid, voiceCopy.guid);
    });

    it("refuses a different room even on the owner's approved voice server", async () => {
      captureFederation(() => ({
        participantToken: "remote-token",
        serverUrl: "wss://livekit.remote.example",
        roomName: "another-channel",
      }));
      const result = await apiFetch(baseUrl, `/livekit/token/${voiceCopy.id}`, { token: alice.token });
      assert.equal(result.res.status, 502);
      assert.equal(result.json.participantToken, undefined);
    });

    it("forwards only the destination server's entrance choice using the local copy's preferences", async () => {
      const { requests } = captureFederation(() => ({
        participantToken: "remote-token",
        serverUrl: "wss://livekit.remote.example",
        roomName: voiceCopy.guid,
      }));
      const user = await database.User.findByPk(alice.id);
      const choices = { [voiceCopy.serverId]: 723, [voiceCopy.serverId + 1]: 901 };
      // The sound exists only on the remote host; there is no local ServerSound row.
      await user.update({ preferences: JSON.stringify({ entranceSounds: choices }) });
      const request = () =>
        apiFetch(baseUrl, `/livekit/token/${voiceCopy.id}`, {
          token: alice.token,
          headers: { [CLIENT_KIND_HEADER]: "mobile" },
        });
      assert.equal((await request()).res.status, 200);
      assert.deepEqual(requests.at(-1)!.options.body, {
        channelGuid: voiceCopy.guid,
        client: "mobile",
        entranceSoundId: 723,
      });
      await user.update({ preferences: JSON.stringify({ entranceSounds: { [voiceCopy.serverId + 1]: 901 } }) });
      assert.equal((await request()).res.status, 200);
      assert.deepEqual(requests.at(-1)!.options.body, { channelGuid: voiceCopy.guid, client: "mobile" });
      await user.update({ preferences: "not json" });
      assert.equal(
        (await FederationVoice.requestToken(alice.id, voiceCopy, "mobile")).participantToken,
        "remote-token",
      );
      assert.equal(requests.at(-1)!.options.body.entranceSoundId, undefined);
    });

    it("won't send our client anywhere but the LiveKit the owner's well-known file names", async () => {
      // its file is read again in case its voice server moved, and still names the one we know
      const files = stubWellKnownFetches({ "remote.example": wellKnown("remote.example", remote.publicKeyB64) });
      try {
        for (const serverUrl of [
          "https://evil.example/",
          "wss://livekit.evil.example",
          "wss://livekit.remote.example/x",
        ]) {
          captureFederation(() => ({ success: true, participantToken: "t", serverUrl, roomName: "r" }));
          const res = await apiFetch(baseUrl, `/livekit/token/${voiceCopy.id}`, { token: alice.token });
          assert.equal(res.res.status, 502, serverUrl);
        }
        // read once, however many tokens name somewhere else
        assert.deepEqual(files.fetched, ["remote.example"]);
      } finally {
        files.restore();
      }
    });

    it("follows an owner that has moved its voice server, once its own file says so", async () => {
      const moved = "wss://voice.remote.example";
      await storage.federation.releaseThrottle("wellknown:remote.example");
      // what we hold of its file still names the old one, as it may for a day
      const files = stubWellKnownFetches({
        "remote.example": { ...wellKnown("remote.example", remote.publicKeyB64), livekit_url: moved },
      });
      try {
        captureFederation(() => ({
          success: true,
          participantToken: "remote-token",
          serverUrl: moved,
          roomName: voiceCopy.guid,
        }));
        const res = await apiFetch(baseUrl, `/livekit/token/${voiceCopy.id}`, { token: alice.token });
        assert.equal(res.res.status, 200, JSON.stringify(res.json));
        assert.equal(res.json.serverUrl, moved);
        assert.equal((await database.Instance.findByPk(remote.row.id)).livekitServerUrl, moved);
        assert.deepEqual(files.fetched, ["remote.example"]);
        // and the page's policy names it, for the web client about to connect there
        assert.ok(InstanceRegistry.cachedLivekitUrls().includes(moved));
      } finally {
        files.restore();
      }
    });

    it("forwards AFK changes to the call's owner using our authenticated user as actor", async () => {
      const { requests } = captureFederation(() => ({ isAfk: true }));
      const result = await apiFetch(baseUrl, `/livekit/afk/${voiceCopy.id}`, {
        method: "PATCH",
        token: alice.token,
        body: { isAfk: true, userId: -1 },
      });
      assert.equal(result.res.status, 200, JSON.stringify(result.json));
      assert.equal(result.json.isAfk, true);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].domain, "remote.example");
      assert.equal(requests[0].method, "POST");
      assert.equal(requests[0].path, "/voice/afk");
      assert.equal(requests[0].options.actor, aliceGuid);
      assert.deepEqual(requests[0].options.body, { channelGuid: voiceCopy.guid, isAfk: true });
    });

    it("rejects malformed AFK replies from the call's instance", async () => {
      captureFederation(() => ({ isAfk: "true" }));
      const result = await apiFetch(baseUrl, `/livekit/afk/${voiceCopy.id}`, {
        method: "PATCH",
        token: alice.token,
        body: { isAfk: true },
      });
      assert.equal(result.res.status, 502);
    });

    it("forwards normalized voice indicators and the connection SID to the call owner", async () => {
      const { requests } = captureFederation(() => ({ isMuted: true, isDeaf: true }));
      const state = { isMuted: true, isDeaf: true, participantSid: "PA_alice" };
      const result = await apiFetch(baseUrl, `/livekit/state/${voiceCopy.id}`, {
        method: "PATCH",
        token: alice.token,
        body: { ...state, isMuted: false, userId: -1 },
      });
      assert.equal(result.res.status, 200, JSON.stringify(result.json));
      assert.equal(requests.length, 1);
      assert.equal(requests[0].path, "/voice/state");
      assert.equal(requests[0].options.actor, aliceGuid);
      assert.deepEqual(requests[0].options.body, { channelGuid: voiceCopy.guid, ...state });
    });

    it("retains the owner's AFK timer when applying a newer server snapshot", async () => {
      const next = { ...snapshot, version: snapshot.version + 1, server: { ...snapshot.server, afkTimeoutSeconds: 0 } };
      await FederationServers.applySnapshot(remote.row, next);
      const server = await database.Server.findByPk(voiceCopy.serverId);
      assert.equal(JSON.parse(server.config).afkTimeoutSeconds, 0);
    });

    it("shows who is in the call there", async () => {
      const version = Date.now();
      await remote.deliver(
        origin,
        remote.activity("channel.live.updated", {
          channelGuid: voiceCopy.guid,
          live: {
            version,
            users: [{ userGuid: bob.guid, username: "bob", isMuted: false, isDeaf: true, isAfk: true, streams: [] }],
          },
        }),
      );
      const live = await storage.channelLive.getChannelLive(voiceCopy.id);
      const bobId = (await database.User.findOne({ where: { guid: bob.guid } })).id;
      assert.deepEqual(
        live?.users.map((user: any) => [user.id, user.isMuted, user.isDeaf, user.isAfk]),
        [[bobId, true, true, true]],
      );
      await remote.deliver(
        origin,
        remote.activity("channel.live.updated", {
          channelGuid: voiceCopy.guid,
          live: {
            version: version + 1,
            users: [{ userGuid: bob.guid, username: "bob", isMuted: true, isDeaf: false, isAfk: false, streams: [] }],
          },
        }),
      );
      assert.equal((await storage.channelLive.getChannelLive(voiceCopy.id))?.users[0].isAfk, false);
      assert.equal((await storage.channelLive.getChannelLive(voiceCopy.id))?.users[0].isDeaf, false);
      await remote.deliver(
        origin,
        remote.activity("channel.live.updated", {
          channelGuid: voiceCopy.guid,
          live: {
            version,
            users: [{ userGuid: bob.guid, username: "bob", isMuted: true, isDeaf: true, isAfk: true, streams: [] }],
          },
        }),
      );
      assert.equal((await storage.channelLive.getChannelLive(voiceCopy.id))?.users[0].isDeaf, false);
      assert.equal((await storage.channelLive.getChannelLive(voiceCopy.id))?.users[0].isAfk, false);
    });

    it("rings us when someone there calls a conversation we are in", async () => {
      // alice takes direct messages, and calls, only from friends
      await befriend(alice.id, (await FederationShadows.upsertUser(remote.row, bob))!);
      const dm = {
        version: Date.now(),
        channel: {
          guid: `channel:remote.example:${"d479de4c-ad01-413e-bf47-5d85cfdb0ceb"}`,
          serverGuid: null,
          categoryGuid: null,
          type: "PRIVATE",
          name: null,
          description: null,
          position: 0,
          isPrivate: false,
          slowModeSeconds: 0,
          userLimit: 0,
          syncedWithCategory: false,
          createdByGuid: bob.guid,
          overrides: [],
          createdAt: new Date().toISOString(),
        },
        members: [
          { userGuid: bob.guid, role: "ADMIN" },
          { userGuid: aliceGuid, role: "MEMBER" },
        ],
        users: snapshot.users,
      };
      await remote.deliver(origin, remote.activity("channel.snapshot", { snapshot: dm }));
      const rings: any[] = [];
      SocketService.emitToChannelExcept = async (channelId: number, exceptUserId: number, event: string, data: any) => {
        rings.push({ channelId, exceptUserId, event, data });
      };
      await remote.deliver(
        origin,
        remote.activity("channel.call.ringing", { channelGuid: dm.channel.guid, caller: bob }),
      );
      assert.equal(rings.length, 1);
      assert.equal(rings[0].event, SocketEventType.CHANNEL_CALL_RINGING);
      assert.equal(rings[0].data.caller.guid, bob.guid);
    });
  });
});
