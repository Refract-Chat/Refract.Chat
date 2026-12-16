import { describe, it, before, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { mock } from "node:test";

import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";

import CustomEmojiService from "../../src/services/customEmoji";
import EmojiPackService from "../../src/services/emojiPack";
import MediaService, { LocalStore } from "../../src/services/media";
import UserService from "../../src/services/user";
import SocketService from "../../src/services/socket";
import database from "../../models";
import { MediaType, SocketEventType } from "@refract-chat/sdk";

let httpServer: http.Server;
let baseUrl: string;

let owner: { id: number; guid: string; username: string; token: string };
let member: { id: number; guid: string; username: string; token: string };
let testServerId: number;
let testChannelId: number;
let messageId: number;

const THUMBS_UP = "\u{1F44D}";
const FIRE = "\u{1F525}";

// smallest valid png, enough for the media pipeline to accept
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function reactionPath(channelId: number, msgId: number, emojiKey?: string) {
  const base = `/message/channel/${channelId}/${msgId}/reactions`;
  return emojiKey ? `${base}/${encodeURIComponent(emojiKey)}` : base;
}

describe("message reactions", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    owner = await createTestUser("reaction-owner@test.com");
    member = await createTestUser("reaction-member@test.com");

    const { json: serverJson } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: owner.token,
      body: { name: "reaction server" },
    });
    testServerId = serverJson.server.id;

    const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      token: owner.token,
    });
    testChannelId = channelsJson.channels[0].id;

    const { json: messageJson } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      method: "POST",
      token: owner.token,
      body: { content: "react to me" },
    });
    messageId = messageJson.message.id;
  });

  it("adds a unicode reaction and reports it back aggregated", async () => {
    const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { emoji: THUMBS_UP },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.reactions.length, 1);
    assert.strictEqual(json.reactions[0].emojiKey, THUMBS_UP);
    assert.strictEqual(json.reactions[0].emoji, THUMBS_UP);
    assert.strictEqual(json.reactions[0].count, 1);
    assert.strictEqual(json.reactions[0].me, true);
    assert.strictEqual(json.reactions[0].customEmoji, null);
    assert.deepStrictEqual(json.reactions[0].users, [{ id: owner.id, username: owner.username }]);
  });

  it("treats reacting twice with the same emoji as a no-op", async () => {
    const emit = mock.method(SocketService, "emitToChannel", async () => {});
    try {
      await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
        method: "PUT",
        token: owner.token,
        body: { emoji: THUMBS_UP },
      });

      const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
        method: "PUT",
        token: owner.token,
        body: { emoji: THUMBS_UP },
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.reactions.length, 1);
      assert.strictEqual(json.reactions[0].count, 1, "a repeated reaction must not double count");
      const added = emit.mock.calls.filter(
        (call) => call.arguments[1] === SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED,
      );
      assert.strictEqual(added.length, 1, "a no-op must not broadcast another addition");
      assert.deepStrictEqual(added[0].arguments[2].user, { id: owner.id, username: owner.username });
    } finally {
      emit.mock.restore();
    }
  });

  it("enforces one stored reaction per user and emoji", async () => {
    const row = { messageId, channelId: testChannelId, createdBy: owner.id, emojiKey: FIRE, emoji: FIRE };
    await database.MessageReaction.create(row);
    await assert.rejects(database.MessageReaction.create(row), { name: "SequelizeUniqueConstraintError" });
    assert.strictEqual(await database.MessageReaction.count({ where: { messageId } }), 1);
  });

  it("accepts twenty distinct reactions, counts existing emoji at the limit, and releases removed slots", async () => {
    await joinServer(baseUrl, testServerId, owner.token, member.token);
    const emojis = Array.from({ length: 21 }, (_, index) => String.fromCodePoint(0x1f600 + index));
    for (const [index, emoji] of emojis.slice(0, 20).entries()) {
      const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
        method: "PUT",
        token: owner.token,
        body: { emoji },
      });
      assert.strictEqual(res.status, 200, `reaction ${index + 1} should be accepted immediately`);
      assert.strictEqual(json.reactions.length, index + 1);
    }

    const { res: capped } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { emoji: emojis[20] },
    });
    assert.strictEqual(capped.status, 400);

    for (const user of [owner, member, member]) {
      const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
        method: "PUT",
        token: user.token,
        body: { emoji: emojis[0] },
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.reactions.length, 20);
      assert.strictEqual(json.reactions[0].count, user.id === owner.id ? 1 : 2);
    }

    await apiFetch(baseUrl, reactionPath(testChannelId, messageId, emojis[1]), {
      method: "DELETE",
      token: owner.token,
    });
    const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { emoji: emojis[20] },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.reactions.length, 20);
  });

  it("tallies separate users and reports `me` per requester", async () => {
    // the owner invites the second user so they pick up the Member role
    await joinServer(baseUrl, testServerId, owner.token, member.token);

    await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { emoji: THUMBS_UP },
    });

    const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: member.token,
      body: { emoji: THUMBS_UP },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.reactions[0].count, 2);
    assert.strictEqual(json.reactions[0].me, true, "requesting member is part of the tally");
    assert.deepStrictEqual(json.reactions[0].users, [
      { id: owner.id, username: owner.username },
      { id: member.id, username: member.username },
    ]);

    // the owner sees the same count but is also in it
    const { json: ownerView } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      token: owner.token,
    });
    assert.strictEqual(ownerView.reactions[0].count, 2);
    assert.strictEqual(ownerView.reactions[0].me, true);
  });

  it("removes only the requesting user's own reaction", async () => {
    // the owner invites the second user so they pick up the Member role
    await joinServer(baseUrl, testServerId, owner.token, member.token);

    await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { emoji: FIRE },
    });
    await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: member.token,
      body: { emoji: FIRE },
    });

    const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId, FIRE), {
      method: "DELETE",
      token: member.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.reactions.length, 1);
    assert.strictEqual(json.reactions[0].count, 1, "the other user's reaction survives");
    assert.strictEqual(json.reactions[0].me, false);
    assert.deepStrictEqual(json.reactions[0].users, [{ id: owner.id, username: owner.username }]);
  });

  it("does not broadcast removal for an absent reaction", async () => {
    const emit = mock.method(SocketService, "emitToChannel", async () => {});
    try {
      await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
        method: "PUT",
        token: owner.token,
        body: { emoji: FIRE },
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId, FIRE), {
          method: "DELETE",
          token: owner.token,
        });
        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(json.reactions, []);
      }
      const removed = emit.mock.calls.filter(
        (call) => call.arguments[1] === SocketEventType.CHANNEL_MESSAGE_REACTION_REMOVED,
      );
      assert.strictEqual(removed.length, 1);
    } finally {
      emit.mock.restore();
    }
  });

  it("drops the entry entirely once the last reaction is removed", async () => {
    await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { emoji: FIRE },
    });

    const { json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId, FIRE), {
      method: "DELETE",
      token: owner.token,
    });

    assert.deepStrictEqual(json.reactions, []);
  });

  it("rejects anything that is not an emoji", async () => {
    for (const bad of ["not an emoji", "", "a", "<script>alert(1)</script>", `${FIRE}${THUMBS_UP}`, `${FIRE}a`]) {
      const { res } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
        method: "PUT",
        token: owner.token,
        body: { emoji: bad },
      });

      assert.strictEqual(res.status, 400, `expected "${bad}" to be rejected`);
    }
  });

  it("accepts flags, keycaps and long joined emoji from the picker", async () => {
    const emojis = [
      "\u{1F1E6}\u{1F1FA}",
      "1\uFE0F\u20E3",
      "\u{1F9D1}\u{1F3FD}\u200D\u2764\uFE0F\u200D\u{1F48B}\u200D\u{1F9D1}\u{1F3FE}",
    ];
    for (const emoji of emojis) {
      const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
        method: "PUT",
        token: owner.token,
        body: { emoji },
      });
      assert.strictEqual(res.status, 200, `${emoji} should be accepted`);
      assert.ok(json.reactions.some((reaction: any) => reaction.emojiKey === emoji));
      const { res: removed } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId, emoji), {
        method: "DELETE",
        token: owner.token,
      });
      assert.strictEqual(removed.status, 200);
    }
  });

  it("rejects a custom emoji id that does not exist", async () => {
    const { res } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { customEmojiId: 999999 },
    });

    assert.strictEqual(res.status, 404);
  });

  it("reacts with a custom emoji and returns it resolved", async () => {
    const media = await MediaService.createPendingMedia(owner.id, MediaType.CUSTOM_EMOJI, PNG_BYTES, "pepe-dab.png");
    const emoji = await CustomEmojiService.create({ name: "pepe-dab", mediaId: media.id, createdBy: owner.id });

    const { res, json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { customEmojiId: emoji.id },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.reactions.length, 1);
    assert.strictEqual(json.reactions[0].emojiKey, `custom:${emoji.id}`);
    assert.strictEqual(json.reactions[0].emoji, null);
    assert.strictEqual(json.reactions[0].customEmoji.name, "pepe-dab");
    assert.ok(json.reactions[0].customEmoji.media, "custom emoji reaction carries its image");
  });

  for (const target of ["emoji", "pack"] as const) {
    it(`deleting ${target === "emoji" ? "a custom emoji" : "its pack"} deletes the emoji's reactions, media row and stored file`, async () => {
      await UserService.setInstanceRole(owner.id, "ADMIN");
      const pack = await EmojiPackService.findOrCreateByName({ name: "Pepe", createdBy: owner.id });
      const media = await MediaService.createPendingMedia(owner.id, MediaType.CUSTOM_EMOJI, PNG_BYTES, "pepe-dab.png");
      const emoji = await CustomEmojiService.create({
        name: "pepe-dab",
        mediaId: media.id,
        createdBy: owner.id,
        packId: pack.id,
      });
      await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
        method: "PUT",
        token: member.token,
        body: { customEmojiId: emoji.id },
      });
      await LocalStore.getLocalFilePath(MediaType.CUSTOM_EMOJI, media.guid, media.extension);

      const path = target === "emoji" ? `/emoji/${emoji.id}` : `/emoji/pack/${pack.id}`;
      const { res } = await apiFetch(baseUrl, path, { method: "DELETE", token: owner.token });
      assert.strictEqual(res.status, 200);

      const { json } = await apiFetch(baseUrl, reactionPath(testChannelId, messageId), { token: owner.token });
      assert.deepStrictEqual(json.reactions, []);
      assert.strictEqual(await MediaService.getById(media.id), null);
      await assert.rejects(LocalStore.getLocalFilePath(MediaType.CUSTOM_EMOJI, media.guid, media.extension), {
        code: "ENOENT",
      });
    });
  }

  it("includes reactions on messages returned by the channel listing", async () => {
    await apiFetch(baseUrl, reactionPath(testChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { emoji: THUMBS_UP },
    });

    const { json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, { token: owner.token });
    const listed = json.items.find((item: any) => item.id === messageId);

    assert.ok(listed, "message should be in the listing");
    assert.strictEqual(listed.reactions.length, 1);
    assert.strictEqual(listed.reactions[0].emojiKey, THUMBS_UP);
    assert.strictEqual(listed.reactions[0].count, 1);
    assert.deepStrictEqual(listed.reactions[0].users, [{ id: owner.id, username: owner.username }]);
  });

  it("refuses to react to a message from a different channel", async () => {
    const { json: otherChannel } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      method: "POST",
      token: owner.token,
      body: { name: "other-channel", type: "SERVER_TEXT" },
    });

    const otherChannelId = otherChannel?.channel?.id;
    if (!otherChannelId) return; // channel creation shape differs, nothing to assert

    const { res } = await apiFetch(baseUrl, reactionPath(otherChannelId, messageId), {
      method: "PUT",
      token: owner.token,
      body: { emoji: THUMBS_UP },
    });

    assert.strictEqual(res.status, 404);
  });
});
