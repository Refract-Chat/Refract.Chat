import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import type http from "node:http";
import jwt from "jsonwebtoken";
import database from "../../models";
import storage from "../../src/redis/redis";
import ChannelService from "../../src/services/channel";
import FederationCall from "../../src/federation/call";
import FederationShadows from "../../src/federation/shadows";
import FederationChannels from "../../src/federation/channels";
import { FederationRequestError } from "../../src/federation/client";
import LivekitRoomService from "../../src/services/livekitRoom";
import TokenService from "../../src/services/token";
import SocketService from "../../src/services/socket";
import LivekitWebhookController from "../../src/controllers/livekitWebhook";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { FakeInstance, LOCAL, captureFederation, enableFederation, resetFederationStubs } from "./fixtures";

describe("federation: private call host and key agreement", () => {
  const getClient = LivekitRoomService.getClient;
  const generateLivekitToken = TokenService.generateLivekitToken;
  const emitToChannelExcept = SocketService.emitToChannelExcept;
  let httpServer: http.Server;
  let baseUrl: string;
  let origin: string;
  let remote: FakeInstance;
  let alice: any;
  let bob: any;
  let bobId: number;
  let dm: any;

  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });
  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("caller.example").register();
    const account = await createTestUser(`private-call-${Date.now()}@test.com`);
    alice = { ...(await database.User.findByPk(account.id)).get({ plain: true }), token: account.token };
    bob = remote.user("bob");
    bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
    captureFederation();
    dm = await ChannelService.createPrivateChannel([alice.id, bobId]);
  });
  afterEach(() => {
    resetFederationStubs();
    LivekitRoomService.getClient = getClient;
    TokenService.generateLivekitToken = generateLivekitToken;
    SocketService.emitToChannelExcept = emitToChannelExcept;
  });
  after(() => httpServer.close());

  it("atomically agrees one host and key when different members start together", async () => {
    const starts = await Promise.all(
      Array.from({ length: 12 }, (_, i) => FederationCall.reserve(dm, i % 2 ? alice : { ...bob, id: bobId })),
    );
    assert.equal(new Set(starts.map((call) => call.callId)).size, 1);
    assert.equal(new Set(starts.map((call) => call.hostDomain)).size, 1);
    assert.equal(new Set(starts.map((call) => call.encryptionKey)).size, 1);
    assert.equal(starts.filter((call) => call.started).length, 1);
    assert.equal(starts[0].hostDomain, remote.domain);
  });

  it("reserves the initiating instance and sends later participants to the same encrypted room", async () => {
    const started = await remote.send(origin, "POST", "/voice/route", { channelGuid: dm.guid }, { actor: bob.guid });
    assert.equal(started.res.status, 200, JSON.stringify(started.json));
    assert.equal(started.json.hostDomain, remote.domain);
    const { requests } = captureFederation((_domain, _method, path, options) => {
      assert.equal(path, "/voice/token");
      assert.equal(options.body.callId, started.json.callId);
      return {
        participantToken: "caller-host-token",
        serverUrl: `wss://livekit.${remote.domain}`,
        roomName: dm.guid,
        encryptionKey: started.json.encryptionKey,
      };
    });
    const joined = await apiFetch(baseUrl, `/livekit/token/${dm.id}`, { token: alice.token });
    assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
    assert.equal(joined.json.serverUrl, `wss://livekit.${remote.domain}`);
    assert.equal(joined.json.encryptionKey, started.json.encryptionKey);
    assert.equal(requests[0].domain, remote.domain);
    assert.equal(requests[0].options.actor, alice.guid);
    assert.equal((await FederationCall.get(dm))?.callId, started.json.callId);
  });

  it("hosts a new call on the instance the caller picks, if someone in the conversation is from it", async () => {
    await assert.rejects(FederationCall.reserve(dm, alice, "elsewhere.example"), /instance in the conversation/);
    assert.equal(await FederationCall.get(dm), null);

    const picked = await FederationCall.reserve(dm, alice, remote.domain);
    assert.equal(picked.hostDomain, remote.domain);
    // the call is running: a later pick doesn't move it
    const later = await FederationCall.reserve(dm, { ...bob, id: bobId }, LOCAL);
    assert.equal(later.callId, picked.callId);
    assert.equal(later.hostDomain, remote.domain);
  });

  it("asks the owner for the picked host over the wire", async () => {
    const started = await remote.send(
      origin,
      "POST",
      "/voice/route",
      { channelGuid: dm.guid, host: LOCAL },
      { actor: bob.guid },
    );
    assert.equal(started.res.status, 200, JSON.stringify(started.json));
    assert.equal(started.json.hostDomain, LOCAL);
  });

  it("fails a join if the selected host returns a different key or room", async () => {
    const route = await FederationCall.reserve(dm, { ...bob, id: bobId });
    for (const changed of [{ encryptionKey: "different" }, { roomName: remote.guid("channel") }]) {
      captureFederation(() => ({
        participantToken: "token",
        serverUrl: `wss://livekit.${remote.domain}`,
        roomName: dm.guid,
        encryptionKey: route.encryptionKey,
        ...changed,
      }));
      const response = await apiFetch(baseUrl, `/livekit/token/${dm.id}`, { token: alice.token });
      assert.equal(response.res.status, 502);
      assert.equal(response.json.error.code, "federation_instance_unreachable");
    }
  });

  it("hosts a call started here in a remote-owned conversation and admits later callers to that same room", async () => {
    const snapshot = (await FederationChannels.buildSnapshot(dm.id))!;
    snapshot.channel.guid = remote.guid("channel");
    snapshot.channel.createdByGuid = bob.guid;
    snapshot.channel.createdAt = new Date(Date.parse(snapshot.channel.createdAt) - 1000).toISOString();
    const channelId = await FederationChannels.applySnapshot(remote.row, snapshot, { admit: [alice.id] });
    assert.ok(channelId);
    const route = {
      callId: "caller-reservation",
      generation: 1,
      hostDomain: LOCAL,
      encryptionKey: "agreed-before-connecting",
      started: true,
    };
    const { requests } = captureFederation((domain, _method, path, options) => {
      assert.equal(domain, remote.domain);
      if (path === "/voice/route") {
        assert.equal(options.actor, alice.guid);
        return route;
      }
      assert.equal(path, "/voice/verify");
      assert.equal(options.body.userGuid, bob.guid);
      assert.equal(options.body.callId, route.callId);
      return { ...route, started: false };
    });
    const local = await apiFetch(baseUrl, `/livekit/token/${channelId}`, { token: alice.token });
    assert.equal(local.res.status, 200, JSON.stringify(local.json));
    assert.equal(local.json.serverUrl, process.env.LIVEKIT_PUBLIC_URL);
    assert.equal(local.json.encryptionKey, route.encryptionKey);
    assert.equal(local.json.roomName, snapshot.channel.guid);
    const localGrants = jwt.verify(local.json.participantToken, process.env.LIVEKIT_API_SECRET!) as jwt.JwtPayload;
    assert.equal(local.json.roomName, localGrants.video.room);
    const joined = await remote.send(
      origin,
      "POST",
      "/voice/token",
      {
        channelGuid: snapshot.channel.guid,
        callId: route.callId,
      },
      { actor: bob.guid },
    );
    assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
    assert.equal(joined.json.serverUrl, local.json.serverUrl);
    assert.equal(joined.json.roomName, local.json.roomName);
    assert.equal(joined.json.encryptionKey, local.json.encryptionKey);
    assert.deepEqual(
      requests.map((request) => request.path),
      ["/voice/route", "/voice/verify"],
    );

    // The owner's current membership decision wins even before a new snapshot arrives.
    const participant = { identity: bob.guid, metadata: (jwt.decode(joined.json.participantToken) as any).metadata };
    const removed: string[] = [];
    LivekitRoomService.getClient = () =>
      ({
        listParticipants: async () => [participant],
        getParticipant: async () => participant,
        removeParticipant: async (_room: string, identity: string) => {
          removed.push(identity);
        },
      }) as any;
    captureFederation(() => {
      throw new FederationRequestError(remote.domain, 403, "insufficient_permissions", "Membership removed.", false);
    });
    const enforced = await remote.send(origin, "POST", "/voice/enforce", {
      channelGuid: snapshot.channel.guid,
      callId: route.callId,
      action: "reconcile",
    });
    assert.equal(enforced.res.status, 200, JSON.stringify(enforced.json));
    assert.deepEqual(removed, [bob.guid]);
  });

  it("sends committed membership enforcement to the selected host", async () => {
    const route = await FederationCall.reserve(dm, { ...bob, id: bobId });
    await storage.channelLive.addUserToChannel(dm.id, dm.guid, {
      id: bobId,
      guid: bob.guid,
      username: bob.username,
      isMuted: false,
      isDeaf: false,
      streams: [],
    });
    await database.ChannelMember.destroy({ where: { channelId: dm.id, userId: bobId } });
    const { requests } = captureFederation(() => ({ success: true }));
    assert.equal(await LivekitRoomService.reconcilePermissions({ id: dm.id }, bobId), true);
    assert.equal(requests[0].domain, remote.domain);
    assert.equal(requests[0].path, "/voice/enforce");
    assert.deepEqual(requests[0].options.body, { channelGuid: dm.guid, callId: route.callId, action: "reconcile" });
  });

  it("rings a retry after the initiating token request failed", async () => {
    TokenService.generateLivekitToken = async () => null;
    assert.equal((await apiFetch(baseUrl, `/livekit/token/${dm.id}`, { token: alice.token })).res.status, 500);
    TokenService.generateLivekitToken = generateLivekitToken;
    let rings = 0;
    SocketService.emitToChannelExcept = async () => {
      rings += 1;
    };
    const retry = await apiFetch(baseUrl, `/livekit/token/${dm.id}`, { token: alice.token });
    assert.equal(retry.res.status, 200, JSON.stringify(retry.json));
    assert.equal(rings, 1);
  });

  it("gives a verified host the shared key only for current members and the matching call", async () => {
    const route = await FederationCall.reserve(dm, { ...bob, id: bobId });
    const body = { channelGuid: dm.guid, userGuid: alice.guid, callId: route.callId };
    const verified = await remote.send(origin, "POST", "/voice/verify", body);
    assert.equal(verified.res.status, 200);
    assert.equal(verified.json.encryptionKey, route.encryptionKey);
    const other = await new FakeInstance("unrelated.example").register();
    assert.equal((await other.send(origin, "POST", "/voice/verify", body)).res.status, 403);
    assert.equal((await remote.send(origin, "POST", "/voice/verify", { ...body, callId: "expired" })).res.status, 403);
    const stranger = await createTestUser(`stranger-${Date.now()}@test.com`);
    const strangerGuid = (await database.User.findByPk(stranger.id)).guid;
    assert.equal(
      (await remote.send(origin, "POST", "/voice/verify", { ...body, userGuid: strangerGuid })).res.status,
      403,
    );
  });

  it("forwards host state without exposing keys and ends only the matching call", async () => {
    const route = await FederationCall.reserve(dm, { ...bob, id: bobId });
    const body = {
      channelGuid: dm.guid,
      callId: route.callId,
      finished: false,
      live: {
        version: Date.now(),
        users: [{ userGuid: bob.guid, username: bob.username, isMuted: false, isDeaf: false, streams: [] }],
      },
    };
    const updated = await remote.send(origin, "POST", "/voice/live", body);
    assert.equal(updated.res.status, 200, JSON.stringify(updated.json));
    const live = await storage.channelLive.getChannelLive(dm.id);
    assert.equal(live?.users[0].guid, bob.guid);
    assert.equal(JSON.stringify(live).includes(route.encryptionKey), false);
    const stale = await remote.send(origin, "POST", "/voice/live", {
      ...body,
      finished: true,
      live: { version: body.live.version - 1, users: [] },
    });
    assert.equal(stale.res.status, 200);
    assert.equal((await FederationCall.get(dm))?.callId, route.callId);
    assert.equal((await remote.send(origin, "POST", "/voice/live", { ...body, callId: "expired" })).res.status, 403);
    const ended = await remote.send(origin, "POST", "/voice/live", {
      ...body,
      finished: true,
      live: { version: body.live.version + 1, users: [] },
    });
    assert.equal(ended.res.status, 200, JSON.stringify(ended.json));
    assert.equal(await FederationCall.get(dm), null);
    const next = await FederationCall.reserve(dm, alice);
    assert.equal(next.hostDomain, LOCAL);
    assert.notEqual(next.encryptionKey, route.encryptionKey);
  });

  it("uses one encryption key for simultaneous joins and rotates after the call ends", async () => {
    const keys = await Promise.all(
      Array.from({ length: 24 }, () => storage.channelLive.getOrGenerateEncryptionKey(dm.id, dm.guid)),
    );
    assert.equal(new Set(keys).size, 1);
    await storage.channelLive.clearChannelLivekitData(dm.id);
    assert.notEqual(await storage.channelLive.getOrGenerateEncryptionKey(dm.id, dm.guid), keys[0]);
  });

  it("a delayed lease refresh or token response cannot replace a newer call", async () => {
    const old = await FederationCall.reserve(dm, alice);
    const getLive = storage.channelLive.getChannelLive.bind(storage.channelLive);
    let reached!: () => void;
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const held = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let first = true;
    storage.channelLive.getChannelLive = async (id) => {
      if (first) {
        first = false;
        reached();
        await held;
      }
      return getLive(id);
    };
    try {
      const staleRefresh = FederationCall.publishLive(dm);
      await paused;
      await FederationCall.publishLive(dm, true);
      const replacement = await FederationCall.reserve(dm, alice);
      resume();
      await staleRefresh;
      assert.equal((await FederationCall.get(dm))?.callId, replacement.callId);
      await assert.rejects(FederationCall.remember(dm, old));
      await FederationCall.publishLive(dm, true);
      await assert.rejects(FederationCall.remember(dm, old));
    } finally {
      resume();
      storage.channelLive.getChannelLive = getLive;
    }
  });

  it("ignores an old room-finished webhook during the next call, including before it connects", async () => {
    await FederationCall.reserve(dm, alice);
    await FederationCall.rememberRoom(dm, "RM_old");
    await FederationCall.publishLive(dm, true);
    const replacement = await FederationCall.reserve(dm, alice);
    // A delayed provider listing from the old reconciliation pass cannot
    // relabel its room SID with this replacement reservation.
    await FederationCall.rememberRoom(dm, "RM_old");
    LivekitRoomService.getClient = () => ({ listRooms: async () => [] }) as any;
    await LivekitWebhookController.handleRoomFinished({ room: { name: dm.guid, sid: "RM_old" } });
    assert.equal((await FederationCall.get(dm))?.callId, replacement.callId);
    await FederationCall.rememberRoom(dm, "RM_new");
    await storage.channelLive.addUserToChannel(dm.id, dm.guid, {
      id: alice.id,
      guid: alice.guid,
      username: alice.username,
      isMuted: false,
      isDeaf: false,
      streams: [],
    });
    await LivekitWebhookController.handleRoomFinished({ room: { name: dm.guid, sid: "RM_old" } });
    assert.equal((await FederationCall.get(dm))?.callId, replacement.callId);
    assert.equal((await storage.channelLive.getChannelLive(dm.id))?.users.length, 1);
    await LivekitWebhookController.handleRoomFinished({ room: { name: dm.guid, sid: "RM_new" } });
    assert.equal(await FederationCall.get(dm), null);
  });

  it("keeps the media key only where the conversation is owned or the call is hosted", async () => {
    // owned here, hosted by the caller's instance: we hand the key out, so we keep it
    const owned = await FederationCall.reserve(dm, { ...bob, id: bobId });
    assert.equal((await FederationCall.get(dm))?.encryptionKey, owned.encryptionKey);

    // owned elsewhere and hosted elsewhere: where the call is, never its key
    const copy = { guid: remote.guid("channel"), instanceId: remote.row.id };
    const elsewhere = {
      callId: "call-elsewhere",
      generation: Date.now(),
      hostDomain: remote.domain,
      encryptionKey: "not-ours-to-keep",
    };
    await FederationCall.remember(copy, elsewhere);
    const held = await FederationCall.get(copy);
    assert.equal(held?.callId, elsewhere.callId);
    assert.equal(held?.hostDomain, remote.domain);
    assert.equal(held?.encryptionKey, undefined);
  });
});
