/**
 * Two real instances federating, driven only through their HTTP APIs: signed
 * requests, Redis-backed outbox and inbox queues, and copies kept on each side.
 *
 * Run with `yarn test:federation`, which starts the instances
 * (scripts/federation-instances.mjs) and passes them in FEDERATION_INSTANCES.
 */
import { describe, it, before } from "mocha";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SocketEventType, SocketManager, combineChannelPermissions, serializePermissions } from "@refract-chat/sdk";

interface IInstance {
  name: string;
  domain: string;
  origin: string;
  api: string;
  livekitUrl: string;
}

interface ISession {
  token: string;
  user: { id: number; guid: string; username: string };
}

const instances: IInstance[] = JSON.parse(process.env.FEDERATION_INSTANCES || "[]");
const [A, B] = instances;

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

async function call(
  instance: IInstance,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; json: any }> {
  const response = await fetch(`${instance.api}${path}`, {
    method: options.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

/** Wait for something another instance is delivering in the background. */
async function eventually<T>(label: string, check: () => Promise<T | null | undefined | false>, timeoutMs = 20_000) {
  const until = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < until) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timed out waiting for ${label}${last ? `: ${String(last)}` : ""}`);
}

async function register(instance: IInstance, name: string): Promise<ISession> {
  const { status, json } = await call(instance, "/auth/email/register", {
    method: "POST",
    body: { email: `${name}-${randomUUID().slice(0, 8)}@example.test`, password: "two-instance-password" },
  });
  assert.equal(status, 200, JSON.stringify(json));
  // These users must opt into discovery before finding each other as strangers.
  const profile = await call(instance, "/user", {
    method: "PATCH",
    token: json.token,
    body: { searchVisibility: "everyone" },
  });
  assert.equal(profile.status, 200, "two-instance fixture search visibility setup must succeed");
  assert.equal(profile.json.success, true);
  assert.equal(profile.json.user.searchVisibility, "everyone");
  return { token: json.token, user: json.user };
}

const address = (session: ISession, instance: IInstance) => `${session.user.username}@${instance.domain}`;

/** Upload a file to an instance, as its own apps do before using it for something. */
async function upload(
  instance: IInstance,
  token: string,
  mediaType: string,
  filename: string,
  bytes: Buffer,
  mimeType: string,
): Promise<{ id: number; guid: string }> {
  const query = new URLSearchParams({ mediaType, filename, mimeType });
  const response = await fetch(`${instance.api}/media/pending?${query}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
    body: bytes,
  });
  const json: any = await response.json();
  assert.ok(json?.media?.id, `upload failed: ${JSON.stringify(json)}`);
  return json.media;
}

describe("two instances federating", function () {
  let alice: ISession; // on A
  let bob: ISession; // on B
  let bobOnA: any; // A's copy of bob

  before(async () => {
    assert.ok(A && B, "FEDERATION_INSTANCES must describe two instances; run `yarn test:federation`");
    alice = await register(A, "alice");
    bob = await register(B, "bob");
  });

  it("each publishes who it is, and the GUIDs it makes name it", async () => {
    for (const instance of [A, B]) {
      const response = await fetch(`${instance.origin}/.well-known/refract.json`);
      assert.equal(response.status, 200);
      const wellKnown: any = await response.json();
      assert.equal(wellKnown.base_url, instance.domain);
      assert.equal(typeof wellKnown.public_key, "string");
    }
    assert.ok(alice.user.guid.startsWith(`user:${A.domain}:`), alice.user.guid);
    assert.ok(bob.user.guid.startsWith(`user:${B.domain}:`), bob.user.guid);
  });

  it("finds someone on the other instance by address and by GUID", async () => {
    const byAddress = await call(A, `/user/search?q=${encodeURIComponent(address(bob, B))}`, { token: alice.token });
    assert.equal(byAddress.status, 200, JSON.stringify(byAddress.json));
    [bobOnA] = byAddress.json.users;
    assert.equal(bobOnA.guid, bob.user.guid);
    assert.equal(bobOnA.instance, B.domain);
    assert.equal(bobOnA.username, address(bob, B));

    const byGuid = await call(A, `/user/search?q=${encodeURIComponent(bob.user.guid)}`, { token: alice.token });
    assert.equal(byGuid.json.users[0].id, bobOnA.id);
  });

  it("becomes friends across instances", async () => {
    const sent = await call(A, "/friends/request", {
      method: "POST",
      token: alice.token,
      body: { recipientGuid: bobOnA.guid },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));

    const request = await eventually("the request to reach B", async () => {
      const { json } = await call(B, "/friends/requests/incoming", { token: bob.token });
      return json.requests?.find((entry: any) => entry.user?.guid === alice.user.guid);
    });
    assert.equal(request.user.username, address(alice, A));

    const accepted = await call(B, `/friends/${request.id}/accept`, { method: "PATCH", token: bob.token });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));

    await eventually("the acceptance to reach A", async () => {
      const { json } = await call(A, "/friends", { token: alice.token });
      return json.friendships?.some((entry: any) => entry.user?.guid === bob.user.guid && entry.status === "ACCEPTED");
    });
  });

  it("talks in a DM started on A, from both sides", async () => {
    const created = await call(A, "/channel/private", {
      method: "POST",
      token: alice.token,
      body: { userGuids: [bobOnA.guid] },
    });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    const dm = created.json.channel;

    const copy = await eventually("B to hold a copy of the DM", async () => {
      const { json } = await call(B, "/channel/private", { token: bob.token });
      return json.channels?.find((channel: any) => channel.guid === dm.guid);
    });
    assert.equal(copy.instance, A.domain);

    const hello = await call(A, `/message/channel/${dm.id}`, {
      method: "POST",
      token: alice.token,
      body: { content: "hi bob" },
    });
    assert.equal(hello.status, 200, JSON.stringify(hello.json));
    await eventually("alice's message to reach B", async () => {
      const { json } = await call(B, `/message/channel/${copy.id}`, { token: bob.token });
      return json.items?.find((message: any) => message.guid === hello.json.message.guid);
    });

    // bob's reply, named by B, goes to A, which owns the conversation, and comes back to B as A stored it
    const reply = await call(B, `/message/channel/${copy.id}`, {
      method: "POST",
      token: bob.token,
      body: { content: "hey alice" },
    });
    assert.equal(reply.status, 200, JSON.stringify(reply.json));
    assert.ok(reply.json.message.guid.startsWith(`message:${B.domain}:`), reply.json.message.guid);
    const onA = await call(A, `/message/channel/${dm.id}`, { token: alice.token });
    assert.ok(onA.json.items.some((message: any) => message.guid === reply.json.message.guid));
  });

  it("buzzes across a DM both ways, shaking only the other person", async () => {
    const created = await call(A, "/channel/private", {
      method: "POST",
      token: alice.token,
      body: { userGuids: [bobOnA.guid] },
    });
    const dm = created.json.channel;
    const copy = await eventually("B to hold a copy of the DM", async () => {
      const { json } = await call(B, "/channel/private", { token: bob.token });
      return json.channels?.find((channel: any) => channel.guid === dm.guid);
    });
    const sockets = { alice: new SocketManager(), bob: new SocketManager() };
    const shaken: Record<"alice" | "bob", any[]> = { alice: [], bob: [] };
    const off = (["alice", "bob"] as const).map((name) =>
      sockets[name].on(SocketEventType.CHANNEL_BUZZ, (event: any) => shaken[name].push(event)),
    );
    try {
      sockets.alice.ensureConnected(A.origin, alice.token);
      sockets.bob.ensureConnected(B.origin, bob.token);
      await eventually("both sockets", async () => sockets.alice.isConnected && sockets.bob.isConnected);

      // alice's, in the conversation A owns: A tells B, which shakes bob
      const sent = await call(A, `/message/channel/${dm.id}/buzz`, { method: "POST", token: alice.token });
      assert.equal(sent.status, 200, JSON.stringify(sent.json));
      const atBob = await eventually("alice's buzz at bob", async () => shaken.bob[0]);
      assert.equal(atBob.channelId, copy.id);
      assert.equal(atBob.sender.guid, alice.user.guid);

      // bob's, in B's copy: B tells A, its owner, which shakes alice and tells no one else
      const back = await call(B, `/message/channel/${copy.id}/buzz`, { method: "POST", token: bob.token });
      assert.equal(back.status, 200, JSON.stringify(back.json));
      const atAlice = await eventually("bob's buzz at alice", async () => shaken.alice[0]);
      assert.equal(atAlice.channelId, dm.id);
      assert.equal(atAlice.sender.guid, bob.user.guid);
      // long enough for an echo of either to have come back to its sender
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.deepEqual([shaken.alice.length, shaken.bob.length], [1, 1]);
    } finally {
      off.forEach((unsubscribe) => unsubscribe());
      sockets.alice.disconnect();
      sockets.bob.disconnect();
    }
  });

  it("hosts a private call on its initiating instance and agrees the key before either client connects", async () => {
    const conversations = await call(A, "/channel/private", { token: alice.token });
    const dm = conversations.json.channels.find((channel: any) =>
      channel.members?.some((member: any) => member.user?.guid === bob.user.guid),
    );
    assert.ok(dm, "the existing DM on A must be available");
    const remoteConversations = await call(B, "/channel/private", { token: bob.token });
    const copy = remoteConversations.json.channels.find((channel: any) => channel.guid === dm.guid);
    assert.ok(copy, "B must have the same DM");

    // Bob starts from B although A owns the conversation. Alice's later join
    // crosses both real signed request paths and must retain B and its key.
    const started = await call(B, `/livekit/token/${copy.id}`, { token: bob.token });
    assert.equal(started.status, 200, "the initiating instance must issue a token");
    assert.equal(started.json.serverUrl, B.livekitUrl);
    assert.equal(typeof started.json.encryptionKey, "string");
    assert.ok(started.json.encryptionKey.length > 0);
    const joined = await call(A, `/livekit/token/${dm.id}`, { token: alice.token });
    assert.equal(joined.status, 200, "the conversation owner must proxy the later join to B");
    assert.equal(joined.json.serverUrl, B.livekitUrl);
    assert.equal(joined.json.roomName, started.json.roomName);
    assert.ok(joined.json.encryptionKey === started.json.encryptionKey, "both clients must receive the shared key");
  });

  describe("a server on B", () => {
    let serverOnB: any;
    let textOnB: any;
    let voiceOnB: any;
    let serverOnA: any;

    before(async () => {
      const created = await call(B, "/server", { method: "POST", token: bob.token, body: { name: "Bob's place" } });
      assert.equal(created.status, 200, JSON.stringify(created.json));
      serverOnB = created.json.server;
      const channels = await call(B, `/channel/server/${serverOnB.id}`, { token: bob.token });
      textOnB = channels.json.channels.find((channel: any) => channel.type === "SERVER_TEXT");
      voiceOnB = channels.json.channels.find((channel: any) => channel.type === "SERVER_VOICE");
      await call(B, `/message/channel/${textOnB.id}`, {
        method: "POST",
        token: bob.token,
        body: { content: "welcome" },
      });
    });

    it("is joined from A with an invite link from B", async () => {
      const link = await call(B, `/server/${serverOnB.id}/invite-links`, {
        method: "POST",
        token: bob.token,
        body: {},
      });
      assert.equal(link.status, 201, JSON.stringify(link.json));
      const code = link.json.link.code;

      const preview = await call(A, `/server/invite-links/${code}?instance=${encodeURIComponent(B.domain)}`, {
        token: alice.token,
      });
      assert.equal(preview.json.invite.server.name, "Bob's place");

      const joined = await call(A, `/server/invite-links/${code}/join`, {
        method: "POST",
        token: alice.token,
        body: { instance: `${B.origin}/invite/${code}` },
      });
      assert.equal(joined.status, 200, JSON.stringify(joined.json));

      const list = await call(A, "/server/list", { token: alice.token });
      serverOnA = list.json.servers.find((server: any) => server.id === joined.json.serverId);
      assert.equal(serverOnA.guid, serverOnB.guid);
      assert.equal(serverOnA.instance, B.domain);
      assert.ok(serverOnA.members.some((member: any) => member.user.guid === bob.user.guid));

      // and B has alice as a member
      const onB = await call(B, `/server/list`, { token: bob.token });
      const members = onB.json.servers.find((server: any) => server.id === serverOnB.id).members;
      assert.ok(members.some((member: any) => member.user.guid === alice.user.guid));
    });

    it("carries messages both ways", async () => {
      const channels = await call(A, `/channel/server/${serverOnA.id}`, { token: alice.token });
      const textOnA = channels.json.channels.find((channel: any) => channel.guid === textOnB.guid);
      const history = await call(A, `/message/channel/${textOnA.id}`, { token: alice.token });
      assert.ok(history.json.items.some((message: any) => message.content === "welcome"));

      const sent = await call(A, `/message/channel/${textOnA.id}`, {
        method: "POST",
        token: alice.token,
        body: { content: "hello from A" },
      });
      assert.equal(sent.status, 200, JSON.stringify(sent.json));
      const onB = await call(B, `/message/channel/${textOnB.id}`, { token: bob.token });
      const stored = onB.json.items.find((message: any) => message.guid === sent.json.message.guid);
      assert.equal(stored.author.guid, alice.user.guid);

      const answer = await call(B, `/message/channel/${textOnB.id}`, {
        method: "POST",
        token: bob.token,
        body: { content: "hello from B" },
      });
      await eventually("bob's message to reach A", async () => {
        const { json } = await call(A, `/message/channel/${textOnA.id}`, { token: alice.token });
        return json.items?.find((message: any) => message.guid === answer.json.message.guid);
      });
    });

    it("gives A's user a token for B's voice server", async () => {
      const channels = await call(A, `/channel/server/${serverOnA.id}`, { token: alice.token });
      const voiceOnA = channels.json.channels.find((channel: any) => channel.guid === voiceOnB.guid);
      const token = await call(A, `/livekit/token/${voiceOnA.id}`, { token: alice.token });
      assert.equal(token.status, 200, JSON.stringify(token.json));
      assert.equal(token.json.serverUrl, B.livekitUrl);
      const claims = JSON.parse(Buffer.from(token.json.participantToken.split(".")[1], "base64url").toString());
      assert.equal(claims.sub, alice.user.guid);
      assert.equal(claims.video.room, voiceOnB.guid);
    });

    it("is managed from A as alice's roles on B allow, and no further", async () => {
      // an ordinary member: B refuses, and A answers with B's refusal
      const refused = await call(A, `/server/${serverOnA.id}`, {
        method: "PATCH",
        token: alice.token,
        body: { name: "mine" },
      });
      assert.equal(refused.status, 403, JSON.stringify(refused.json));
      assert.equal(refused.json.error.code, "insufficient_permissions");

      // bob makes her an admin of his server, by the copy B holds of her
      const onB = await call(B, "/server/list", { token: bob.token });
      const aliceOnB = onB.json.servers
        .find((server: any) => server.id === serverOnB.id)
        .members.find((member: any) => member.user.guid === alice.user.guid);
      const roles = await call(B, `/role/${serverOnB.id}`, { token: bob.token });
      const admin = roles.json.roles.find((role: any) => role.systemKey === "admin");
      const granted = await call(B, `/role/${serverOnB.id}/member/${aliceOnB.user.guid}`, {
        method: "POST",
        token: bob.token,
        body: { roleId: admin.id },
      });
      assert.equal(granted.status, 200, JSON.stringify(granted.json));
      await eventually("her new role to reach A", async () => {
        const { json } = await call(A, `/role/${serverOnA.id}/member/${alice.user.guid}`, { token: alice.token });
        return json.roles?.some((role: any) => role.systemKey === "admin");
      });

      // what she does on A is done on B, and A answers in its own ids with its copy already up to date
      const made = await call(A, `/channel/server/${serverOnA.id}`, {
        method: "POST",
        token: alice.token,
        body: { name: "from-a", type: "SERVER_TEXT" },
      });
      assert.equal(made.status, 200, JSON.stringify(made.json));
      assert.equal(made.json.channel.name, "from-a");
      assert.equal(made.json.channel.serverId, serverOnA.id);
      const channelsOnA = await call(A, `/channel/server/${serverOnA.id}`, { token: alice.token });
      assert.ok(channelsOnA.json.channels.some((channel: any) => channel.id === made.json.channel.id));
      const channelsOnB = await call(B, `/channel/server/${serverOnB.id}`, { token: bob.token });
      const madeOnB = channelsOnB.json.channels.find((channel: any) => channel.guid === made.json.channel.guid);
      assert.equal(madeOnB.name, "from-a");

      const renamed = await call(A, `/server/${serverOnA.id}`, {
        method: "PATCH",
        token: alice.token,
        body: { name: "Bob's place, says Alice" },
      });
      assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
      assert.equal(renamed.json.server.id, serverOnA.id);
      assert.equal(renamed.json.server.name, "Bob's place, says Alice");
      const listedOnB = await call(B, "/server/list", { token: bob.token });
      assert.equal(
        listedOnB.json.servers.find((server: any) => server.id === serverOnB.id).name,
        "Bob's place, says Alice",
      );

      // what only B keeps: an invite link made from A is B's, and its audit log names her as A knows her
      const link = await call(A, `/server/${serverOnA.id}/invite-links`, {
        method: "POST",
        token: alice.token,
        body: { expiresInSeconds: 3600, maxUses: 1 },
      });
      assert.equal(link.status, 201, JSON.stringify(link.json));
      assert.equal(link.json.link.serverId, serverOnA.id);
      assert.equal(link.json.link.createdBy.id, alice.user.id);
      const linksOnA = await call(A, `/server/${serverOnA.id}/invite-links`, { token: alice.token });
      assert.ok(linksOnA.json.links.some((entry: any) => entry.code === link.json.link.code));
      const linksOnB = await call(B, `/server/${serverOnB.id}/invite-links`, { token: bob.token });
      assert.ok(linksOnB.json.links.some((entry: any) => entry.code === link.json.link.code));

      const log = await call(A, `/server/${serverOnA.id}/audit-log?action=channel_create`, { token: alice.token });
      assert.equal(log.status, 200, JSON.stringify(log.json));
      const created = log.json.entries.find((entry: any) => entry.targetName === "from-a");
      assert.equal(created.actor.id, alice.user.id);
      assert.equal(created.actor.instance, undefined);
      assert.equal(created.targetId, made.json.channel.id);

      // a picture she uploads to A becomes B's own file: B fetches it from A and keeps it
      const icon = await upload(A, alice.token, "server_icon", "icon.png", TINY_PNG, "image/png");
      const pictured = await call(A, `/server/${serverOnA.id}`, {
        method: "PATCH",
        token: alice.token,
        body: { icon: icon.id },
      });
      assert.equal(pictured.status, 200, JSON.stringify(pictured.json));
      const servedByB = (await call(B, "/server/list", { token: bob.token })).json.servers.find(
        (server: any) => server.id === serverOnB.id,
      ).icon;
      assert.ok(servedByB?.url, "B must show the icon");
      assert.notEqual(servedByB.guid, icon.guid, "B keeps a file of its own, not A's upload");
      const shownOnA = (await call(A, "/server/list", { token: alice.token })).json.servers.find(
        (server: any) => server.guid === serverOnB.guid,
      ).icon;
      assert.equal(shownOnA.guid, servedByB.guid);
      const iconBytes = await fetch(`${A.origin}${shownOnA.url}`, {
        headers: { authorization: `Bearer ${alice.token}` },
      });
      assert.equal(iconBytes.status, 200, "A shows it from its copy of B's file");

      // a sound, likewise: uploaded to A, kept by B, in the soundboard both instances show
      const wav = Buffer.alloc(64);
      wav.write("RIFF", 0, "ascii");
      wav.write("WAVE", 8, "ascii");
      const clip = await upload(A, alice.token, "soundboard_sound", "ding.wav", wav, "audio/wav");
      const sound = await call(A, `/soundboard/server/${serverOnA.id}`, {
        method: "POST",
        token: alice.token,
        body: { name: "Ding", mediaId: clip.id, durationMs: 500 },
      });
      assert.equal(sound.status, 201, JSON.stringify(sound.json));
      assert.deepEqual([sound.json.sound.name, sound.json.sound.serverId], ["Ding", serverOnA.id]);
      for (const [instance, session, serverId] of [
        [A, alice, serverOnA.id],
        [B, bob, serverOnB.id],
      ] as const) {
        const board = await call(instance, `/soundboard/server/${serverId}`, { token: session.token });
        assert.ok(
          board.json.sounds.some((entry: any) => entry.id === sound.json.sound.id && entry.name === "Ding"),
          `${instance.name} must list the sound`,
        );
      }

      // its calendar: bob turns it on, she makes an event from A, and both instances show it
      const calendar = await call(B, `/server/${serverOnB.id}`, {
        method: "PATCH",
        token: bob.token,
        body: { calendarsEnabled: true },
      });
      assert.equal(calendar.status, 200, JSON.stringify(calendar.json));
      await eventually("the calendar to show on A", async () => {
        const { json } = await call(A, "/server/list", { token: alice.token });
        const config = json.servers?.find((server: any) => server.guid === serverOnB.guid)?.config;
        return JSON.parse(config || "{}").calendarsEnabled === true;
      });
      const day = 24 * 60 * 60 * 1000;
      const event = await call(A, `/calendar/servers/${serverOnA.id}/events`, {
        method: "POST",
        token: alice.token,
        body: {
          name: "Movie night",
          startsAt: new Date(Date.now() + day).toISOString(),
          endsAt: new Date(Date.now() + day + 60 * 60 * 1000).toISOString(),
        },
      });
      assert.equal(event.status, 200, JSON.stringify(event.json));
      assert.deepEqual(
        [event.json.event.name, event.json.event.serverId, event.json.event.createdBy],
        ["Movie night", serverOnA.id, alice.user.id],
      );
      const range = `from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 7 * day).toISOString())}`;
      for (const [instance, session, serverId] of [
        [A, alice, serverOnA.id],
        [B, bob, serverOnB.id],
      ] as const) {
        const events = await call(instance, `/calendar/servers/${serverId}/events?${range}`, { token: session.token });
        assert.equal(events.status, 200, JSON.stringify(events.json));
        assert.ok(
          events.json.events.some((entry: any) => entry.id === event.json.event.id && entry.name === "Movie night"),
          `${instance.name} must list the event`,
        );
      }

      // badges don't cross instances, so they stay B's own to manage
      const badge = await call(A, `/badges/server/${serverOnA.id}`, {
        method: "POST",
        token: alice.token,
        body: { name: "x" },
      });
      assert.equal(badge.status, 409, JSON.stringify(badge.json));
      assert.equal(badge.json.error.code, "remote_object_readonly");

      // a change on B reaches A in the next snapshot
      await call(B, `/server/${serverOnB.id}`, {
        method: "PATCH",
        token: bob.token,
        body: { name: "Bob's new place" },
      });
      await eventually("the rename to reach A", async () => {
        const { json } = await call(A, "/server/list", { token: alice.token });
        return json.servers?.find((server: any) => server.guid === serverOnB.guid)?.name === "Bob's new place";
      });
    });

    it("gets a bot from A: made there by alice, kept by B, with a token that is B's alone", async () => {
      const rolesOnA = await call(A, `/role/${serverOnA.id}`, { token: alice.token });
      const memberOnA = rolesOnA.json.roles.find((role: any) => role.systemKey === "member");
      const path = `/server/${serverOnA.id}/bots`;
      const made = await call(A, path, {
        method: "POST",
        token: alice.token,
        body: {
          name: "Helper",
          roleIds: [memberOnA.id],
          serverPermissionMask: "0",
          channelPermissionMask: serializePermissions(combineChannelPermissions("view_channel", "send_messages")),
        },
      });
      assert.equal(made.status, 201, JSON.stringify(made.json));
      const { bot, token } = made.json;
      // answered in A's ids, with her as who made it and who stands behind it
      assert.deepEqual(
        [bot.serverId, bot.createdBy, bot.authorizedBy, bot.roleIds, bot.status],
        [serverOnA.id, alice.user.id, alice.user.id, [memberOnA.id], "active"],
      );

      // B keeps it, and A lists it only by asking B
      const botsOnB = () => call(B, `/server/${serverOnB.id}/bots`, { token: bob.token });
      const kept = (await botsOnB()).json.bots.find((entry: any) => entry.id === bot.id);
      assert.equal(kept.name, "Helper");
      const listedOnA = await call(A, path, { token: alice.token });
      assert.deepEqual(
        listedOnA.json.bots.map((entry: any) => [entry.id, entry.userId]),
        [[bot.id, bot.userId]],
      );

      // the token is B's: there it is the bot, and on A it is nothing
      const itself = await call(B, "/user", { token });
      assert.equal(itself.status, 200, JSON.stringify(itself.json));
      assert.deepEqual([itself.json.user.id, itself.json.user.isBot], [kept.userId, true]);
      assert.equal((await call(A, "/user", { token })).status, 401);

      // what it says on B reaches A like anyone's, from the member A knows it as
      const said = await call(B, `/message/channel/${textOnB.id}`, {
        method: "POST",
        token,
        body: { content: "beep" },
      });
      assert.equal(said.status, 200, JSON.stringify(said.json));
      const channels = await call(A, `/channel/server/${serverOnA.id}`, { token: alice.token });
      const textOnA = channels.json.channels.find((channel: any) => channel.guid === textOnB.guid);
      const heard = await eventually("the bot's message to reach A", async () => {
        const { json } = await call(A, `/message/channel/${textOnA.id}`, { token: alice.token });
        return json.items?.find((message: any) => message.guid === said.json.message.guid);
      });
      assert.equal(heard.createdBy, bot.userId);
      // and A shows it isn't a person: beside what it says, and among the members
      assert.equal(heard.author.isBot, true);
      const membersOnA = (await call(A, "/server/list", { token: alice.token })).json.servers.find(
        (server: any) => server.id === serverOnA.id,
      ).members;
      assert.equal(membersOnA.find((member: any) => member.userId === bot.userId).user.isBot, true);
      assert.ok(!membersOnA.find((member: any) => member.user.guid === bob.user.guid).user.isBot);

      // a picture for it, sent to A as a file, becomes B's own and is what both show
      const sent = await fetch(`${A.api}${path}/${bot.id}/avatar?filename=bot.png`, {
        method: "POST",
        headers: { authorization: `Bearer ${alice.token}`, "content-type": "application/octet-stream" },
        body: TINY_PNG,
      });
      const pictured: any = await sent.json();
      assert.equal(sent.status, 200, JSON.stringify(pictured));
      assert.ok(pictured.bot.icon?.url, "A must show the bot's picture");
      const iconOnB = (await botsOnB()).json.bots.find((entry: any) => entry.id === bot.id).icon;
      assert.equal(pictured.bot.icon.guid, iconOnB.guid);

      // a new token asked for on A ends the old one on B
      const rotated = await call(A, `${path}/${bot.id}/rotate-token`, { method: "POST", token: alice.token, body: {} });
      assert.equal(rotated.status, 200, JSON.stringify(rotated.json));
      assert.equal((await call(B, "/user", { token })).status, 401);
      assert.equal((await call(B, "/user", { token: rotated.json.token })).status, 200);

      // the bot goes by her standing on B: without the role that let her make it, it is suspended
      const onB = await call(B, "/server/list", { token: bob.token });
      const aliceOnB = onB.json.servers
        .find((server: any) => server.id === serverOnB.id)
        .members.find((member: any) => member.user.guid === alice.user.guid);
      const rolesOnB = await call(B, `/role/${serverOnB.id}`, { token: bob.token });
      const admin = rolesOnB.json.roles.find((role: any) => role.systemKey === "admin");
      const taken = await call(B, `/role/${serverOnB.id}/member/${aliceOnB.user.guid}/${admin.id}`, {
        method: "DELETE",
        token: bob.token,
      });
      assert.equal(taken.status, 200, JSON.stringify(taken.json));
      assert.equal((await call(B, "/user", { token: rotated.json.token })).status, 401);
      assert.equal((await botsOnB()).json.bots.find((entry: any) => entry.id === bot.id).status, "suspended");
      // and B no longer lets her manage any
      const refused = await call(A, path, { token: alice.token });
      assert.equal(refused.status, 403, JSON.stringify(refused.json));
    });

    it("is left from A", async () => {
      const left = await call(A, `/server/${serverOnA.id}/leave`, { method: "DELETE", token: alice.token });
      assert.equal(left.status, 200, JSON.stringify(left.json));
      const list = await call(A, "/server/list", { token: alice.token });
      assert.ok(!list.json.servers.some((server: any) => server.guid === serverOnB.guid));
      const onB = await call(B, "/server/list", { token: bob.token });
      const members = onB.json.servers.find((server: any) => server.id === serverOnB.id).members;
      assert.ok(!members.some((member: any) => member.user.guid === alice.user.guid));
    });
  });

  it("passes profile changes to the instances that know someone", async () => {
    const changed = await call(A, "/user", {
      method: "PATCH",
      token: alice.token,
      body: { displayName: "Alice of A" },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.json));
    await eventually("the new name to reach B", async () => {
      const { json } = await call(B, "/friends", { token: bob.token });
      return (
        json.friendships?.find((entry: any) => entry.user?.guid === alice.user.guid)?.user.displayName === "Alice of A"
      );
    });
  });

  it("delivers CSS-only profile edits and clearing through the federation queues", async () => {
    const friends = await call(B, "/friends", { token: bob.token });
    const aliceOnB = friends.json.friendships.find((entry: any) => entry.user?.guid === alice.user.guid)?.user;
    assert.ok(aliceOnB, "B must already hold A's profile through their friendship");
    const profilePath = `/user/${aliceOnB.guid}/profile`;
    // Prime the on-open refresh throttle before editing. Subsequent reads must
    // observe signed user.updated deliveries, rather than fetching A on demand.
    const opened = await call(B, profilePath, { token: bob.token });
    assert.equal(opened.status, 200, JSON.stringify(opened.json));
    for (const customCss of [".profile-bio { color: #db2777; }", ".profile-bio { color: #2563eb; }", null]) {
      const changed = await call(A, "/user", {
        method: "PATCH",
        token: alice.token,
        body: { customCss },
      });
      assert.equal(changed.status, 200, JSON.stringify(changed.json));
      await eventually("the CSS-only profile change to reach B", async () => {
        const { status, json } = await call(B, profilePath, { token: bob.token });
        return status === 200 && json.profile?.customCss === customCss;
      });
    }
  });
});
