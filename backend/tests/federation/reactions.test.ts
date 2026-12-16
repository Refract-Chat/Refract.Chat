import assert from "node:assert/strict";
import { mock } from "node:test";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import { IFederatedReactionSnapshot, MediaType } from "@refract-chat/sdk";

import database from "../../models";
import FederationMessages from "../../src/federation/messages";
import FederationReactions from "../../src/federation/reactions";
import FederationServers from "../../src/federation/servers";
import FederationShadows, { describeUser } from "../../src/federation/shadows";
import { FederationRequestError } from "../../src/federation/client";
import MessageReactionService from "../../src/services/messageReaction";
import CustomEmojiService from "../../src/services/customEmoji";
import MediaService from "../../src/services/media";
import ServerMemberService from "../../src/services/serverMember";
import redisStorage from "../../src/redis/redis";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { TINY_PNG } from "../images";
import {
  captureFederation,
  enableFederation,
  FakeInstance,
  remoteServerSnapshot,
  resetFederationStubs,
  wireMessage,
} from "./fixtures";

describe("federation: message reactions", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let remote: FakeInstance;
  let alice: Awaited<ReturnType<typeof createTestUser>>;
  let aliceRow: any;
  let bob: ReturnType<FakeInstance["user"]>;
  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });
  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser("federation-react@test.example");
    aliceRow = await database.User.findByPk(alice.id);
    bob = remote.user("bob");
    captureFederation();
  });
  afterEach(resetFederationStubs);

  async function ownMessage() {
    const server = await apiFetch(env.baseUrl, "/server", {
      method: "POST",
      token: alice.token,
      body: { name: "Home" },
    });
    const channel = await database.Channel.findOne({ where: { serverId: server.json.server.id, type: "SERVER_TEXT" } });
    const sent = await apiFetch(env.baseUrl, `/message/channel/${channel.id}`, {
      method: "POST",
      token: alice.token,
      body: { content: "hello" },
    });
    const message = await database.Message.findByPk(sent.json.message.id);
    const bobId = await FederationShadows.upsertUser(remote.row, bob);
    await ServerMemberService.addMember(channel.serverId, bobId!);
    return { channel, message, bobId };
  }

  async function remoteMessage(reactions?: IFederatedReactionSnapshot) {
    const snapshot = remoteServerSnapshot(bob, aliceRow);
    await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
    const wire = {
      ...wireMessage(snapshot.channels[0].guid, bob.guid, "remote message"),
      ...(reactions ? { reactions } : {}),
    };
    const applied = await FederationMessages.apply(remote.row, wire, bob);
    const message = await database.Message.findByPk(applied!.id);
    const channel = await database.Channel.findByPk(message.channelId);
    return { message, channel, wire };
  }

  it("authorizes signed actors, deduplicates additions and publishes authoritative removal snapshots", async () => {
    const { message, channel, bobId } = await ownMessage();
    const { delivered } = captureFederation();
    const path = `/messages/${encodeURIComponent(message.guid)}/reactions`;
    const body = { emoji: "👍", customEmojiGuid: null, remove: false };
    const first = await remote.send(env.socketUrl, "POST", path, body, { actor: bob.guid });
    assert.equal(first.res.status, 200, JSON.stringify(first.json));
    assert.ok(first.json.reactions.version > 0);
    assert.deepEqual(first.json.reactions.entries[0].userGuids, [bob.guid]);
    const duplicate = await remote.send(env.socketUrl, "POST", path, body, { actor: bob.guid });
    assert.equal(duplicate.json.reactions.version, first.json.reactions.version);
    assert.equal(await database.MessageReaction.count({ where: { messageId: message.id, createdBy: bobId } }), 1);
    const outsider = remote.user("outsider");
    await FederationShadows.upsertUser(remote.row, outsider);
    const denied = await remote.send(env.socketUrl, "POST", path, body, { actor: outsider.guid });
    assert.equal(denied.res.status, 403);
    const noActor = await remote.send(env.socketUrl, "POST", path, body);
    assert.equal(noActor.res.status, 403);
    const malformed = await remote.send(
      env.socketUrl,
      "POST",
      path,
      { ...body, emoji: "not an emoji" },
      { actor: bob.guid },
    );
    assert.equal(malformed.res.status, 400);
    const removed = await remote.send(env.socketUrl, "POST", path, { ...body, remove: true }, { actor: bob.guid });
    assert.equal(removed.res.status, 200);
    assert.ok(removed.json.reactions.version > first.json.reactions.version);
    assert.deepEqual(removed.json.reactions.entries, []);
    const updates = delivered.filter((item) => item.activity.type === "message.updated");
    assert.equal(updates.length, 2);
    assert.equal((updates[1].activity.payload as any).message.channelGuid, channel.guid);
    assert.equal((updates[1].activity.payload as any).message.reactions.version, removed.json.reactions.version);
  });

  it("forwards local reactions to the owner and applies its returned state without writing on refusal", async () => {
    const { message, channel } = await remoteMessage();
    const ownUser = await describeUser(aliceRow);
    let version = 0;
    captureFederation((_domain, method, path, options) => {
      assert.equal(method, "POST");
      assert.equal(path, `/messages/${encodeURIComponent(message.guid)}/reactions`);
      assert.equal(options.actor, aliceRow.guid);
      return {
        messageGuid: message.guid,
        channelGuid: channel.guid,
        reactions: {
          version: ++version,
          entries: options.body.remove ? [] : [{ emoji: "🔥", customEmoji: null, userGuids: [aliceRow.guid] }],
          users: [ownUser],
        },
      };
    });
    const path = `/message/channel/${channel.id}/${message.id}/reactions`;
    const added = await apiFetch(env.baseUrl, path, { method: "PUT", token: alice.token, body: { emoji: "🔥" } });
    assert.equal(added.res.status, 200, JSON.stringify(added.json));
    assert.equal(added.json.reactions[0].me, true);
    const removed = await apiFetch(env.baseUrl, `${path}/${encodeURIComponent("🔥")}`, {
      method: "DELETE",
      token: alice.token,
    });
    assert.equal(removed.res.status, 200);
    assert.deepEqual(removed.json.reactions, []);
    captureFederation(() => {
      throw new FederationRequestError(remote.domain, 403, "insufficient_permissions", "Denied by owner", false);
    });
    const denied = await apiFetch(env.baseUrl, path, { method: "PUT", token: alice.token, body: { emoji: "🔥" } });
    assert.equal(denied.res.status, 403);
    assert.equal(await database.MessageReaction.count({ where: { messageId: message.id } }), 0);
  });

  it("hydrates history reactions, ignores stale snapshots and clears legacy rows with version zero", async () => {
    const { message, wire } = await remoteMessage({
      version: 3,
      entries: [{ emoji: "👍🏽", customEmoji: null, userGuids: [bob.guid] }],
      users: [bob],
    });
    assert.equal((await MessageReactionService.listForMessage(message.id, alice.id))[0].count, 1);
    await FederationMessages.apply(remote.row, { ...wire, reactions: { version: 4, entries: [], users: [] } });
    await FederationMessages.apply(remote.row, wire);
    assert.deepEqual(await MessageReactionService.listForMessage(message.id, alice.id), []);
    await redisStorage.client.del(`federation:reactions:received:${message.guid}`);
    await MessageReactionService.add({
      messageId: message.id,
      channelId: message.channelId,
      userId: alice.id,
      emoji: "🔥",
    });
    await FederationReactions.apply(remote.row, message, { version: 0, entries: [], users: [] });
    assert.equal(await database.MessageReaction.count({ where: { messageId: message.id } }), 0);
    const imposter = await new FakeInstance("imposter.example").register();
    await FederationReactions.apply(imposter.row, message, {
      version: 100,
      entries: [{ emoji: "🔥", customEmoji: null, userGuids: [bob.guid] }],
      users: [bob],
    });
    assert.equal(await database.MessageReaction.count({ where: { messageId: message.id } }), 0);
  });

  it("maps portable custom reactions to hidden local IDs and allows members to reuse them", async () => {
    const { message, channel } = await ownMessage();
    const emoji = {
      guid: remote.guid("emoji"),
      name: "party",
      media: {
        guid: remote.guid("media"),
        mediaType: MediaType.CUSTOM_EMOJI,
        extension: "gif",
        fileName: null,
        size: 10,
      },
    };
    captureFederation((_domain, method, path) => {
      assert.equal(method, "GET");
      assert.equal(path, `/emoji/${encodeURIComponent(emoji.guid)}`);
      return { emoji };
    });
    const added = await remote.send(
      env.socketUrl,
      "POST",
      `/messages/${encodeURIComponent(message.guid)}/reactions`,
      { emoji: null, customEmojiGuid: emoji.guid, remove: false },
      { actor: bob.guid },
    );
    assert.equal(added.res.status, 200, JSON.stringify(added.json));
    const shadow = await database.CustomEmoji.findOne({ where: { guid: emoji.guid } });
    assert.ok(shadow.serverId < 0);
    const catalog = await apiFetch(env.baseUrl, "/emoji", { token: alice.token });
    assert.ok(!JSON.stringify(catalog.json).includes(emoji.guid));
    const reuse = await apiFetch(env.baseUrl, `/message/channel/${channel.id}/${message.id}/reactions`, {
      method: "PUT",
      token: alice.token,
      body: { customEmojiId: shadow.id },
    });
    assert.equal(reuse.res.status, 200, JSON.stringify(reuse.json));
    assert.equal(reuse.json.reactions[0].count, 2);
    assert.equal(reuse.json.reactions[0].customEmoji.guid, emoji.guid);
    const [wire] = await FederationMessages.toWire([message]);
    assert.equal(wire.reactions!.entries[0].customEmoji!.media.guid, emoji.media.guid);
    const another = await apiFetch(env.baseUrl, `/message/channel/${channel.id}`, {
      method: "POST",
      token: alice.token,
      body: { content: "another" },
    });
    const invalid = await apiFetch(env.baseUrl, `/message/channel/${channel.id}/${another.json.message.id}/reactions`, {
      method: "PUT",
      token: alice.token,
      body: { customEmojiId: shadow.id },
    });
    assert.equal(invalid.res.status, 400);
  });

  it("keeps message delivery and removals working while an emoji source is offline, then retries the same version", async () => {
    const emoji = {
      guid: remote.guid("emoji"),
      name: "party",
      media: {
        guid: remote.guid("media"),
        mediaType: MediaType.CUSTOM_EMOJI,
        extension: "gif",
        fileName: null,
        size: 10,
      },
    };
    captureFederation(() => {
      throw new FederationRequestError(remote.domain, 502, "federation_instance_unreachable", "Offline", true);
    });
    const state: IFederatedReactionSnapshot = {
      version: 3,
      entries: [
        { emoji: "🔥", customEmoji: null, userGuids: [bob.guid] },
        { emoji: null, customEmoji: emoji, userGuids: [bob.guid] },
      ],
      users: [bob],
    };
    const { message, wire } = await remoteMessage(state);
    assert.equal(message.content, "remote message");
    assert.deepEqual(await redisStorage.federation.reactionSyncState(message.guid), { version: 3, pending: true });
    assert.equal((await MessageReactionService.listForMessage(message.id, alice.id)).length, 1);
    await FederationReactions.apply(remote.row, message, { version: 2, entries: [], users: [] });
    assert.equal((await MessageReactionService.listForMessage(message.id, alice.id)).length, 1);
    captureFederation(() => ({ emoji }));
    await FederationMessages.apply(remote.row, wire);
    assert.equal((await MessageReactionService.listForMessage(message.id, alice.id)).length, 2);
    assert.deepEqual(await redisStorage.federation.reactionSyncState(message.guid), { version: 3, pending: false });
  });

  it("keeps old image identity when a source reuses an emoji name", async () => {
    const { message } = await ownMessage();
    const makeEmoji = () => ({
      guid: remote.guid("emoji"),
      name: "same_name",
      media: {
        guid: remote.guid("media"),
        mediaType: MediaType.CUSTOM_EMOJI,
        extension: "png",
        fileName: null,
        size: 10,
      },
    });
    const first = makeEmoji();
    const replacement = makeEmoji();
    captureFederation((_domain, _method, path) => ({
      emoji: path.endsWith(encodeURIComponent(first.guid)) ? first : replacement,
    }));
    for (const emoji of [first, replacement]) {
      const added = await remote.send(
        env.socketUrl,
        "POST",
        `/messages/${encodeURIComponent(message.guid)}/reactions`,
        { emoji: null, customEmojiGuid: emoji.guid, remove: false },
        { actor: bob.guid },
      );
      assert.equal(added.res.status, 200, JSON.stringify(added.json));
    }
    const rows = await database.CustomEmoji.findAll({ where: { guid: [first.guid, replacement.guid] } });
    assert.equal(new Set(rows.map((row: any) => row.serverId)).size, 2);
    const bars = await MessageReactionService.listForMessage(message.id, alice.id);
    assert.deepEqual(
      new Set(bars.map((entry) => entry.customEmoji!.media!.guid)),
      new Set([first.media.guid, replacement.media.guid]),
    );
  });

  it("publishes a newer empty reaction state when a local emoji is deleted", async () => {
    const { message } = await ownMessage();
    const media = await MediaService.createPendingMedia(alice.id, MediaType.CUSTOM_EMOJI, TINY_PNG, "party.png");
    const emoji = await CustomEmojiService.create({ name: "party", mediaId: media.id, createdBy: alice.id });
    await FederationReactions.change(message, aliceRow, { emoji: null, customEmojiGuid: emoji.guid, remove: false });
    const before = await FederationReactions.snapshot(message);
    const { delivered } = captureFederation();
    await CustomEmojiService.remove(emoji.id);
    const updates = delivered.filter((item) => item.activity.type === "message.updated");
    assert.equal(updates.length, 1);
    const state = (updates[0].activity.payload as any).message.reactions;
    assert.ok(state.version > before.version);
    assert.deepEqual(state.entries, []);
  });

  it("keeps source versions increasing after the Redis snapshot cache expires", async () => {
    const { message } = await ownMessage();
    const clock = mock.method(Date, "now", () => 2_000_000_000_000);
    try {
      const before = await FederationReactions.snapshot(message);
      assert.equal((await FederationReactions.snapshot(message)).version, before.version);
      await redisStorage.client.del(`federation:reactions:source:${message.guid}`);
      clock.mock.mockImplementation(() => 2_000_000_000_001);
      assert.ok((await FederationReactions.snapshot(message)).version > before.version);
    } finally {
      clock.mock.restore();
    }
  });

  it("retries a committed snapshot after its final Redis write fails without applying an older delivery", async () => {
    const { message } = await remoteMessage({
      version: 3,
      entries: [{ emoji: "🔥", customEmoji: null, userGuids: [bob.guid] }],
      users: [bob],
    });
    const remember = redisStorage.federation.rememberReactionSyncState.bind(redisStorage.federation);
    const failure = mock.method(redisStorage.federation, "rememberReactionSyncState", async (guid, state) => {
      if (!state.pending) throw new Error("Redis write failed");
      return remember(guid, state);
    });
    try {
      await assert.rejects(
        FederationReactions.apply(remote.row, message, { version: 4, entries: [], users: [] }),
        /Redis write failed/,
      );
    } finally {
      failure.mock.restore();
    }
    await FederationReactions.apply(remote.row, message, {
      version: 3,
      entries: [{ emoji: "🔥", customEmoji: null, userGuids: [bob.guid] }],
      users: [bob],
    });
    assert.equal(await database.MessageReaction.count({ where: { messageId: message.id } }), 0);
    await FederationReactions.apply(remote.row, message, { version: 4, entries: [], users: [] });
    assert.deepEqual(await redisStorage.federation.reactionSyncState(message.guid), { version: 4, pending: false });
  });

  it("does not insert a reaction when its emoji is deleted after initial resolution", async () => {
    const { message } = await ownMessage();
    const media = await MediaService.createPendingMedia(alice.id, MediaType.CUSTOM_EMOJI, TINY_PNG, "party.png");
    const emoji = await CustomEmojiService.create({ name: "party", mediaId: media.id, createdBy: alice.id });
    const list = MessageReactionService.listForMessage;
    const interception = mock.method(MessageReactionService, "listForMessage", async (...args: [number, number]) => {
      await database.CustomEmoji.destroy({ where: { id: emoji.id } });
      return list.apply(MessageReactionService, args);
    });
    try {
      await assert.rejects(
        () =>
          FederationReactions.change(message, aliceRow, { emoji: null, customEmojiGuid: emoji.guid, remove: false }),
        /no longer available/,
      );
      assert.equal(await database.MessageReaction.count({ where: { messageId: message.id } }), 0);
    } finally {
      interception.mock.restore();
    }
  });

  it("removes reaction rows when their message is deleted", async () => {
    const { message, channel } = await ownMessage();
    await FederationReactions.change(message, aliceRow, { emoji: "🔥", customEmojiGuid: null, remove: false });
    const deleted = await apiFetch(env.baseUrl, `/message/channel/${channel.id}/${message.id}`, {
      method: "DELETE",
      token: alice.token,
    });
    assert.equal(deleted.res.status, 200, JSON.stringify(deleted.json));
    assert.equal(await database.MessageReaction.count({ where: { messageId: message.id } }), 0);
  });
});
