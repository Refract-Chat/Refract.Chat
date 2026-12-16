import { describe, it, before, after, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { access } from "node:fs/promises";

import { MAX_GROUP_CONVERSATION_MEMBERS, SocketEventType } from "@refract-chat/sdk";

import database from "../../models";
import LivekitRoomService from "../../src/services/livekitRoom";
import MediaService, { LocalStore } from "../../src/services/media";
import SocketService from "../../src/services/socket";
import { createTestServer, createTestUser, apiFetch, befriend, joinServer } from "../helpers";
import { TINY_PNG, uploadBinary } from "../images";

describe("channel api", () => {
  let httpServer: http.Server;
  let baseUrl: string;

  let user1: { id: number; guid: string; username: string; token: string };
  let user2: { id: number; guid: string; username: string; token: string };

  let testServerId: number;
  let testChannelId: number;

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    user1 = await createTestUser("channel1@test.com");
    user2 = await createTestUser("channel2@test.com");
    // conversations are between friends (or people whose settings allow it)
    await befriend(user1.id, user2.id);

    // create test server
    const { json } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: user1.token,
      body: { name: "test server" },
    });

    console.log("Created test server", json);

    testServerId = json.server.id;
    testChannelId = json.channels.text.id;

    console.log("Test server ID:", testServerId, "Test channel ID:", testChannelId);
  });

  after(() => {
    if (httpServer) httpServer.close();
  });

  it("renames private conversations for members, validates names, and restores automatic names", async () => {
    const { json: created } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: { userGuids: [user2.guid] },
    });
    const path = `/channel/private/${created.channel.id}`;
    const rename = (token: string, name: unknown) =>
      apiFetch(baseUrl, path, {
        method: "PATCH",
        token,
        body: { name },
      });
    const outsider = await createTestUser("rename-outsider@test.com");
    assert.equal((await rename(outsider.token, "No access")).res.status, 404);
    for (const name of [null, 42, "x".repeat(129)]) {
      assert.equal((await rename(user1.token, name)).res.status, 400);
    }
    const named = await rename(user2.token, "  Our chat  ");
    assert.equal(named.res.status, 200);
    assert.equal(named.json.channel.name, "Our chat");
    const { json: listed } = await apiFetch(baseUrl, "/channel/private", { token: user1.token });
    assert.equal(listed.channels.find((c: any) => c.id === created.channel.id).name, "Our chat");
    assert.equal((await rename(user1.token, "  ")).json.channel.name, null);
    assert.equal(
      (
        await apiFetch(baseUrl, `/channel/private/${testChannelId}`, {
          method: "PATCH",
          token: user1.token,
          body: { name: "Server channel" },
        })
      ).res.status,
      404,
    );
  });

  it("get channel messages (happy path)", async () => {
    const { res, json } = await apiFetch(baseUrl, `/message/channel/${testChannelId}`, {
      token: user1.token,
    });

    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(json.items));
    assert.ok(typeof json.newestTimestamp === "number");
    assert.ok(typeof json.oldestTimestamp === "number");
  });

  it("persists 18+ channel flags, validates booleans, preserves them when duplicating, and enforces edit permissions", async () => {
    const path = `/channel/server/${testServerId}/${testChannelId}`;
    const update = (token: string, isNsfw: unknown) =>
      apiFetch(baseUrl, path, {
        method: "PATCH",
        token,
        body: { isNsfw },
      });
    assert.equal((await update(user2.token, true)).res.status, 403);
    for (const value of ["true", 1, null, []]) {
      assert.equal((await update(user1.token, value)).res.status, 400);
    }
    const changed = await update(user1.token, true);
    assert.equal(changed.res.status, 200);
    assert.equal(changed.json.channel.isNsfw, true);
    const listed = await apiFetch(baseUrl, `/channel/server/${testServerId}`, { token: user1.token });
    assert.equal(listed.json.channels.find((channel: any) => channel.id === testChannelId).isNsfw, true);
    const copied = await apiFetch(baseUrl, `${path}/duplicate`, { method: "POST", token: user1.token, body: {} });
    assert.equal(copied.res.status, 200);
    assert.equal(copied.json.channel.isNsfw, true);
    assert.equal((await update(user1.token, false)).json.channel.isNsfw, false);
    const create = (isNsfw: unknown) =>
      apiFetch(baseUrl, `/channel/server/${testServerId}`, {
        method: "POST",
        token: user1.token,
        body: { name: "adults", isNsfw },
      });
    assert.equal((await create("yes")).res.status, 400);
    const created = await create(true);
    assert.equal(created.res.status, 200);
    assert.equal(created.json.channel.isNsfw, true);
  });

  it("get channel messages with pagination", async () => {
    const { res, json } = await apiFetch(
      baseUrl,
      `/message/channel/${testChannelId}?limit=10&beforeTimestamp=${Date.now()}`,
      {
        token: user1.token,
      },
    );

    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(json.items));
    assert.ok(json.items.length <= 10);
    assert.ok(typeof json.newestTimestamp === "number");
    assert.ok(typeof json.oldestTimestamp === "number");
  });

  it("get channel members (happy path)", async () => {
    const { res, json } = await apiFetch(baseUrl, `/channel/${testChannelId}/members`, {
      token: user1.token,
    });

    console.log("Get channel members response", json);

    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(json.members));
    assert.ok(json.members.length > 0);
    // for server channels, it returns flattened user objects
    assert.ok(json.members.some((m: any) => m.id === user1.id));
    assert.ok(json.members[0].username, "should include user fields");
  });

  it("get channel members should fail without view_channels permission", async () => {
    // create a user without any roles in the server
    const user3 = await createTestUser("channel3@test.com");

    // invite user3 to server (gets default member role)
    await joinServer(baseUrl, testServerId, user1.token, user3.token);

    // get user3's roles and remove them
    const { json: rolesJson } = await apiFetch(baseUrl, `/role/${testServerId}/member/${user3.guid}`, {
      token: user1.token,
    });

    // remove all roles
    for (const role of rolesJson.roles || []) {
      await apiFetch(baseUrl, `/role/${testServerId}/member/${user3.guid}/${role.id}`, {
        method: "DELETE",
        token: user1.token,
      });
    }

    // try to get members as user3 (should fail without any roles)
    const { res } = await apiFetch(baseUrl, `/channel/${testChannelId}/members`, {
      token: user3.token,
    });

    assert.strictEqual(res.status, 403);
  });

  it("create server text channel (happy path)", async () => {
    const { res, json } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      method: "POST",
      token: user1.token,
      body: {
        serverId: testServerId,
        name: "new-channel",
        type: "SERVER_TEXT",
      },
    });

    console.log("Create channel response", json);

    assert.strictEqual(res.status, 200);
    assert.ok(json.channel);
    assert.strictEqual(json.channel.name, "new-channel");
    assert.strictEqual(json.channel.serverId, testServerId);
  });

  for (const type of ["SERVER_TEXT", "SERVER_VOICE"]) {
    it(`preserves spaces, case, punctuation and Unicode in ${type} names`, async () => {
      const name = "Café & Games 🎮 / 日本語";
      const { res, json } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
        method: "POST",
        token: user1.token,
        body: { name: `  ${name}  `, type },
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(json.channel.name, name);
      assert.strictEqual(json.channel.type, type);

      const renamed = "Team  Lounge — Équipe 🗣️";
      const updated = await apiFetch(baseUrl, `/channel/server/${testServerId}/${json.channel.id}`, {
        method: "PATCH",
        token: user1.token,
        body: { name: `  ${renamed}  ` },
      });
      assert.strictEqual(updated.res.status, 200);
      assert.strictEqual(updated.json.channel.name, renamed);

      const { json: refreshed } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
        token: user1.token,
      });
      assert.strictEqual(refreshed.channels.find((channel: any) => channel.id === json.channel.id).name, renamed);
    });
  }

  it("rejects missing, blank and non-string channel names", async () => {
    for (const name of [undefined, null, "", "   ", "\t\n", 42, true, {}, []]) {
      const { res, json } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
        method: "POST",
        token: user1.token,
        body: { name, type: "SERVER_TEXT" },
      });

      assert.strictEqual(res.status, 400, JSON.stringify({ name, json }));
      assert.strictEqual(json.error?.code, "name_required");
    }
  });

  it("update server channel and persist ordering fields", async () => {
    const { json: channelsJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      token: user1.token,
    });
    const generalCategoryId = channelsJson.categories[0].id;

    const { json: createJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      method: "POST",
      token: user1.token,
      body: {
        name: "sortable-channel",
        type: "SERVER_TEXT",
        categoryId: generalCategoryId,
      },
    });

    const channelId = createJson.channel.id;

    const { res, json } = await apiFetch(baseUrl, `/channel/server/${testServerId}/${channelId}`, {
      method: "PATCH",
      token: user1.token,
      body: {
        name: "moved-channel",
        position: 5,
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.channel.name, "moved-channel");
    assert.strictEqual(json.channel.position, 5);

    const { json: refreshedJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      token: user1.token,
    });
    assert.strictEqual(refreshedJson.channels[0].id, channelId);
    assert.strictEqual(refreshedJson.channels[0].name, "moved-channel");
  });

  it("deletes a server channel, revokes its voice token and retries room cleanup after an outage", async () => {
    const { json: createJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      method: "POST",
      token: user1.token,
      body: {
        name: "delete-me",
        type: "SERVER_VOICE",
      },
    });

    const channelId = createJson.channel.id;
    assert.equal((await apiFetch(baseUrl, `/livekit/token/${channelId}`, { token: user1.token })).res.status, 200);
    const token = await database.UserToken.findOne({ where: { userId: user1.id, tokenType: "LIVEKIT" } });
    const getClient = LivekitRoomService.getClient;
    const closedRooms: string[] = [];
    let providerAvailable = false;
    LivekitRoomService.getClient = () =>
      ({
        deleteRoom: async (roomName: string) => {
          closedRooms.push(roomName);
          if (!providerAvailable) throw new Error("Voice unavailable");
        },
      }) as any;
    try {
      const { res, json } = await apiFetch(baseUrl, `/channel/server/${testServerId}/${channelId}`, {
        method: "DELETE",
        token: user1.token,
      });
      assert.equal(res.status, 200, JSON.stringify(json));
      assert.equal(json.success, true);
      assert.equal(await database.Channel.findByPk(channelId), null);
      assert.equal(await database.UserToken.findByPk(token.id), null);
      assert.deepEqual(closedRooms, [createJson.channel.guid]);
      const retry = await database.VoiceEnforcement.findOne({
        where: { action: "delete", roomName: createJson.channel.guid },
      });
      assert.equal(retry.attempts, 1);
      providerAvailable = true;
      await retry.update({ nextAttemptAt: new Date(0) });
      await LivekitRoomService.retryPending();
      assert.equal(await database.VoiceEnforcement.findByPk(retry.id), null);
      assert.deepEqual(closedRooms, [createJson.channel.guid, createJson.channel.guid]);
    } finally {
      LivekitRoomService.getClient = getClient;
    }

    const { json: refreshedJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      token: user1.token,
    });
    assert.ok(!refreshedJson.channels.some((channel: any) => channel.id === channelId));
  });

  it("update category position using existing patch route", async () => {
    const { json: existingJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      token: user1.token,
    });
    const firstCategoryId = existingJson.categories[0].id;

    const { json: createJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}/categories`, {
      method: "POST",
      token: user1.token,
      body: {
        name: "Second Category",
      },
    });

    const categoryId = createJson.category.id;

    const { res: movedRes, json: movedJson } = await apiFetch(
      baseUrl,
      `/channel/server/${testServerId}/categories/${categoryId}`,
      {
        method: "PATCH",
        token: user1.token,
        body: {
          position: 0,
        },
      },
    );

    const { res: shiftedRes, json: shiftedJson } = await apiFetch(
      baseUrl,
      `/channel/server/${testServerId}/categories/${firstCategoryId}`,
      {
        method: "PATCH",
        token: user1.token,
        body: {
          position: 1,
        },
      },
    );

    assert.strictEqual(movedRes.status, 200);
    assert.strictEqual(movedJson.category.position, 0);
    assert.strictEqual(shiftedRes.status, 200);
    assert.strictEqual(shiftedJson.category.position, 1);

    const { json: refreshedJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      token: user1.token,
    });
    assert.strictEqual(refreshedJson.categories[0].id, categoryId);
    assert.strictEqual(refreshedJson.categories[0].position, 0);
    assert.strictEqual(refreshedJson.categories[1].id, firstCategoryId);
    assert.strictEqual(refreshedJson.categories[1].position, 1);
  });

  it("update category patch persists a single category position without rebalancing siblings", async () => {
    const { json: createJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}/categories`, {
      method: "POST",
      token: user1.token,
      body: {
        name: "Third Category",
      },
    });

    const categoryId = createJson.category.id;

    const { res, json } = await apiFetch(baseUrl, `/channel/server/${testServerId}/categories/${categoryId}`, {
      method: "PATCH",
      token: user1.token,
      body: {
        position: 0,
      },
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.category.position, 0);

    const { json: refreshedJson } = await apiFetch(baseUrl, `/channel/server/${testServerId}`, {
      token: user1.token,
    });
    const refreshedCategory = refreshedJson.categories.find((category: any) => category.id === categoryId);
    assert.ok(refreshedCategory);
    assert.strictEqual(refreshedCategory.position, 0);
  });

  it("remove private channel member (happy path)", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: {
        userGuids: [user2.guid],
      },
    });

    const privateChannelId = createJson.channel.id;

    const { res, json } = await apiFetch(baseUrl, `/channel/private/${privateChannelId}/members/${user2.guid}`, {
      method: "DELETE",
      token: user1.token,
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.success, true);

    const { json: user1Channels } = await apiFetch(baseUrl, "/channel/private", {
      token: user1.token,
    });
    const { json: user2Channels } = await apiFetch(baseUrl, "/channel/private", {
      token: user2.token,
    });

    assert.ok(user1Channels.channels.some((channel: any) => channel.id === privateChannelId));
    assert.ok(!user2Channels.channels.some((channel: any) => channel.id === privateChannelId));
  });

  describe("leaving private conversations", () => {
    const start = async () =>
      (
        await apiFetch(baseUrl, "/channel/private", {
          method: "POST",
          token: user1.token,
          body: { userGuids: [user2.guid] },
        })
      ).json.channel;
    const leave = (channelId: number, user: typeof user1, deleteIfLast = false) =>
      apiFetch(baseUrl, `/channel/private/${channelId}/members/${user.guid}`, {
        method: "DELETE",
        token: user.token,
        body: { deleteIfLast },
      });

    it("serializes simultaneous departures so an unconfirmed last member stays", async () => {
      const channel = await start();
      const results = await Promise.all([leave(channel.id, user1), leave(channel.id, user2)]);
      assert.deepEqual(results.map(({ res }) => res.status).sort(), [200, 409]);
      assert.equal(results.find(({ res }) => res.status === 409)!.json.error.code, "last_channel_member");
      const remaining = await database.ChannelMember.findAll({ where: { channelId: channel.id } });
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0].userId, results[0].res.status === 409 ? user1.id : user2.id);
      assert.ok(await database.Channel.findByPk(channel.id));
    });

    it("tells a departing caller to disconnect even while the voice provider is unavailable", async () => {
      const channel = await start();
      assert.equal((await apiFetch(baseUrl, `/livekit/token/${channel.id}`, { token: user2.token })).res.status, 200);
      const getClient = LivekitRoomService.getClient;
      const emitToUser = SocketService.emitToUser;
      const events: Array<{ userId: number; event: string; data: any }> = [];
      LivekitRoomService.getClient = () =>
        ({
          listParticipants: async () => {
            throw new Error("Voice unavailable");
          },
        }) as any;
      SocketService.emitToUser = async (userId, event, data) => {
        events.push({ userId, event, data });
      };
      try {
        assert.equal((await leave(channel.id, user2)).res.status, 200);
        assert.ok(
          events.some(
            ({ userId, event, data }) =>
              userId === user2.id && event === SocketEventType.VOICE_DISCONNECTED && data.channelId === channel.id,
          ),
        );
        assert.equal(await database.ChannelMember.count({ where: { channelId: channel.id, userId: user2.id } }), 0);
        assert.equal(await database.VoiceEnforcement.count({ where: { roomName: channel.guid } }), 1);
      } finally {
        LivekitRoomService.getClient = getClient;
        SocketService.emitToUser = emitToUser;
      }
    });

    it("treats an outdated deletion confirmation as only the caller leaving when someone joined", async () => {
      const channel = await start();
      const message = await apiFetch(baseUrl, `/message/channel/${channel.id}`, {
        method: "POST",
        token: user1.token,
        body: { content: "Keep our history" },
      });
      assert.equal((await leave(channel.id, user2)).res.status, 200);
      assert.equal((await leave(channel.id, user1)).res.status, 409);
      const joined = await apiFetch(baseUrl, `/channel/private/${channel.id}/members`, {
        method: "POST",
        token: user1.token,
        body: { userGuids: [user2.guid] },
      });
      assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
      const invalid = await apiFetch(baseUrl, `/channel/private/${channel.id}/members/${user2.guid}`, {
        method: "DELETE",
        token: user1.token,
        body: { deleteIfLast: true },
      });
      assert.equal(invalid.res.status, 400);
      assert.equal((await leave(channel.id, user1, true)).res.status, 200);
      assert.ok(await database.Channel.findByPk(channel.id));
      assert.ok(await database.Message.findByPk(message.json.message.id));
      const remaining = await database.ChannelMember.findAll({ where: { channelId: channel.id } });
      assert.deepEqual(
        remaining.map((member) => member.userId),
        [user2.id],
      );
      assert.equal((await leave(channel.id, user1, true)).res.status, 403);
    });

    it("requires final confirmation, preserves forwarded files, and retries failed media and voice cleanup", async () => {
      const channel = await start();
      const attachments: Array<{ media: { id: number; guid: string; extension: string }; message: { id: number } }> =
        [];
      for (const filename of ["private.png", "forwarded.png"]) {
        const upload = await uploadBinary(baseUrl, user1.token, "message_attachment", filename, TINY_PNG);
        assert.equal(upload.status, 200, JSON.stringify(upload.json));
        const sent = await apiFetch(baseUrl, `/message/channel/${channel.id}`, {
          method: "POST",
          token: user1.token,
          body: { content: filename, mediaIds: [upload.json.media.id] },
        });
        assert.equal(sent.res.status, 200, JSON.stringify(sent.json));
        attachments.push({ media: await database.Media.findByPk(upload.json.media.id), message: sent.json.message });
      }
      const [privateFile, sharedFile] = attachments;
      const forwarded = await apiFetch(baseUrl, `/message/channel/${channel.id}/${sharedFile.message.id}/forward`, {
        method: "POST",
        token: user1.token,
        body: { targetChannelId: testChannelId },
      });
      assert.equal(forwarded.res.status, 200, JSON.stringify(forwarded.json));
      assert.equal(forwarded.json.message.media.length, 1);
      assert.equal(forwarded.json.message.media[0].url, `/api/v1/media/message_attachment/${sharedFile.media.guid}`);
      const pinned = await apiFetch(baseUrl, `/message/channel/${channel.id}/pin/${privateFile.message.id}`, {
        method: "POST",
        token: user1.token,
      });
      assert.equal(pinned.res.status, 200);
      assert.equal((await leave(channel.id, user2)).res.status, 200);
      const refused = await leave(channel.id, user1);
      assert.equal(refused.res.status, 409);
      assert.equal(refused.json.error.code, "last_channel_member");
      assert.equal(await database.Message.count({ where: { channelId: channel.id } }), 2);
      assert.equal((await database.Media.findByPk(privateFile.media.id)).status, "linked");
      assert.equal((await apiFetch(baseUrl, `/livekit/token/${channel.id}`, { token: user1.token })).res.status, 200);
      const voiceToken = await database.UserToken.findOne({ where: { userId: user1.id, tokenType: "LIVEKIT" } });
      const privatePath = await LocalStore.getLocalFilePath(
        "message_attachment",
        privateFile.media.guid,
        privateFile.media.extension,
      );
      const sharedPath = await LocalStore.getLocalFilePath(
        "message_attachment",
        sharedFile.media.guid,
        sharedFile.media.extension,
      );
      const getClient = LivekitRoomService.getClient;
      const deleteStorageObject = MediaService.deleteStorageObject;
      const rooms: string[] = [];
      let voiceAvailable = false;
      LivekitRoomService.getClient = () =>
        ({
          deleteRoom: async (name: string) => {
            rooms.push(name);
            if (!voiceAvailable) throw new Error("Voice unavailable");
          },
        }) as any;
      MediaService.deleteStorageObject = async () => {
        throw new Error("Storage unavailable");
      };
      try {
        const deleted = await leave(channel.id, user1, true);
        assert.equal(deleted.res.status, 200, JSON.stringify(deleted.json));
        assert.equal(await database.Channel.findByPk(channel.id), null);
        for (const model of [database.Message, database.ChannelMember, database.ChannelRead, database.ChannelPin])
          assert.equal(await model.count({ where: { channelId: channel.id } }), 0);
        assert.equal(
          await database.MessageMedia.count({ where: { messageId: attachments.map(({ message }) => message.id) } }),
          0,
        );
        assert.equal(await database.UserToken.findByPk(voiceToken.id), null);
        assert.deepEqual(rooms, [channel.guid]);
        const retry = await database.VoiceEnforcement.findOne({ where: { roomName: channel.guid, action: "delete" } });
        assert.equal(retry.attempts, 1);
        assert.equal((await database.Media.findByPk(privateFile.media.id)).status, "removed");
        assert.equal((await database.Media.findByPk(sharedFile.media.id)).status, "linked");
        assert.equal(
          await database.MessageMedia.count({
            where: { messageId: forwarded.json.message.id, mediaId: sharedFile.media.id },
          }),
          1,
        );
        await access(privatePath);
        await access(sharedPath);

        // The same periodic cleanup paths finish the persisted work after recovery.
        MediaService.deleteStorageObject = deleteStorageObject;
        assert.equal(await MediaService.cleanupUnlinkedMedia(), 1);
        await assert.rejects(access(privatePath), { code: "ENOENT" });
        await access(sharedPath);
        assert.equal(await database.Media.findByPk(privateFile.media.id), null);
        voiceAvailable = true;
        await retry.update({ nextAttemptAt: new Date(0) });
        await LivekitRoomService.retryPending();
        assert.equal(await database.VoiceEnforcement.findByPk(retry.id), null);
        assert.deepEqual(rooms, [channel.guid, channel.guid]);
      } finally {
        LivekitRoomService.getClient = getClient;
        MediaService.deleteStorageObject = deleteStorageObject;
      }
    });
  });

  describe("deleting a conversation for yourself", () => {
    const send = async (user: { token: string }, channelId: number, content: string, replyToMessageId?: number) =>
      (
        await apiFetch(baseUrl, `/message/channel/${channelId}`, {
          method: "POST",
          token: user.token,
          body: { content, ...(replyToMessageId ? { replyToMessageId } : {}) },
        })
      ).json.message;
    const contents = async (user: { token: string }, channelId: number) =>
      (await apiFetch(baseUrl, `/message/channel/${channelId}`, { token: user.token })).json.items.map(
        (message: any) => message.content,
      );
    const listed = async (user: { token: string }, channelId: number) =>
      (await apiFetch(baseUrl, "/channel/private", { token: user.token })).json.channels.find(
        (channel: any) => channel.id === channelId,
      );

    it("takes what was said so far from you alone, and the next message brings it back", async () => {
      const { json: created } = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: user1.token,
        body: { userGuids: [user2.guid] },
      });
      const channelId = created.channel.id;
      const old = await send(user2, channelId, `before <@user:${user1.id}>`);
      const mine = await send(user1, channelId, "my reply", old.id);
      const pinned = await apiFetch(baseUrl, `/message/channel/${channelId}/pin/${old.id}`, {
        method: "POST",
        token: user1.token,
      });
      assert.equal(pinned.res.status, 200, JSON.stringify(pinned.json));
      const mentions = async () =>
        (await apiFetch(baseUrl, "/read", { token: user1.token })).json.mentionCounts[channelId] ?? 0;
      assert.equal(await mentions(), 1);

      const cleared = await apiFetch(baseUrl, `/channel/private/${channelId}/history`, {
        method: "DELETE",
        token: user1.token,
      });
      assert.equal(cleared.res.status, 200, JSON.stringify(cleared.json));
      assert.ok(cleared.json.clearedAt);
      assert.ok(cleared.json.hiddenAt);
      assert.ok((await listed(user1, channelId)).hiddenAt);

      // gone for them, however it is asked for
      assert.deepEqual(await contents(user1, channelId), []);
      assert.equal(await mentions(), 0);
      const pins = await apiFetch(baseUrl, `/message/channel/${channelId}/pins`, { token: user1.token });
      assert.deepEqual(pins.json.pins, []);
      for (const [method, path, body] of [
        ["GET", `/message/channel/${channelId}/around/${old.id}`],
        ["POST", `/message/channel/${channelId}`, { content: "again", replyToMessageId: old.id }],
        ["PUT", `/message/channel/${channelId}/${old.id}/reactions`, { emoji: "👍" }],
        ["GET", `/message/channel/${channelId}/${old.id}/reactions`],
        ["POST", `/message/channel/${channelId}/${old.id}/forward`, { targetChannelId: channelId }],
        ["PATCH", `/message/channel/${channelId}/${mine.id}`, { content: "edited" }],
        ["DELETE", `/message/channel/${channelId}/${mine.id}`],
        ["POST", `/message/channel/${channelId}/pin/${mine.id}`],
      ] as const) {
        const { res } = await apiFetch(baseUrl, path, { method, token: user1.token, body });
        assert.equal(res.status, 404, `${method} ${path}`);
      }

      // the other person keeps all of it, and is not told
      assert.deepEqual(await contents(user2, channelId), ["my reply", `before <@user:${user1.id}>`]);
      assert.equal((await listed(user2, channelId)).hiddenAt, null);
      const theirPins = await apiFetch(baseUrl, `/message/channel/${channelId}/pins`, { token: user2.token });
      assert.deepEqual(
        theirPins.json.pins.map((pin: any) => pin.messageId),
        [old.id],
      );

      // what is said next is theirs again, and a reply to the old message quotes none of it
      const next = await send(user2, channelId, "still there?", old.id);
      assert.equal((await listed(user1, channelId)).hiddenAt, null);
      const { json: page } = await apiFetch(baseUrl, `/message/channel/${channelId}`, { token: user1.token });
      assert.deepEqual(
        page.items.map((message: any) => message.content),
        ["still there?"],
      );
      assert.equal(page.items[0].replyTo.unavailable, true);
      assert.equal(page.items[0].replyTo.content, "");
      const { json: theirs } = await apiFetch(baseUrl, `/message/channel/${channelId}`, { token: user2.token });
      assert.equal(theirs.items.find((message: any) => message.id === next.id).replyTo.id, old.id);
      const around = await apiFetch(baseUrl, `/message/channel/${channelId}/around/${next.id}`, {
        token: user1.token,
      });
      assert.deepEqual(
        around.json.items.map((message: any) => message.id),
        [next.id],
      );
    });

    it("is only for someone in a private conversation", async () => {
      const { json: created } = await apiFetch(baseUrl, "/channel/private", {
        method: "POST",
        token: user1.token,
        body: { userGuids: [user2.guid] },
      });
      const outsider = await createTestUser("channel3@test.com");
      for (const [user, channelId] of [
        [outsider, created.channel.id],
        [user1, testChannelId],
        [user1, 999999],
      ] as const) {
        const { res } = await apiFetch(baseUrl, `/channel/private/${channelId}/history`, {
          method: "DELETE",
          token: user.token,
        });
        assert.equal(res.status, 404, `${channelId}`);
      }
    });
  });

  describe("group conversations", () => {
    const startConversation = async (owner: { token: string }, userGuids: unknown[]) =>
      apiFetch(baseUrl, "/channel/private", { method: "POST", token: owner.token, body: { userGuids } });
    const add = (actor: { token: string }, channelId: number, userGuids: unknown) =>
      apiFetch(baseUrl, `/channel/private/${channelId}/members`, {
        method: "POST",
        token: actor.token,
        body: { userGuids },
      });
    const listed = async (user: { token: string }, channelId: number) => {
      const { json } = await apiFetch(baseUrl, "/channel/private", { token: user.token });
      return json.channels.find((channel: any) => channel.id === channelId);
    };

    it("starting a group with several friends makes one conversation, and starting it again finds it", async () => {
      const user3 = await createTestUser("channel3@test.com");
      await befriend(user1.id, user3.id);

      const first = await startConversation(user1, [user2.guid, user3.guid]);
      assert.strictEqual(first.res.status, 200, JSON.stringify(first.json));
      const memberIds = first.json.channel.members.map((member: any) => member.userId).sort();
      assert.deepStrictEqual(memberIds, [user1.id, user2.id, user3.id].sort());

      const again = await startConversation(user1, [user3.guid, user2.guid, user3.guid]);
      assert.strictEqual(again.json.channel.id, first.json.channel.id);
      assert.ok(await listed(user3, first.json.channel.id));

      // nobody, or too many
      assert.strictEqual((await startConversation(user1, [])).res.status, 400);
      const crowd = Array.from({ length: MAX_GROUP_CONVERSATION_MEMBERS }, (_, index) => `user:test.local:${index}`);
      const tooMany = await startConversation(user1, crowd);
      assert.strictEqual(tooMany.json.error.code, "group_too_large");
    });

    it("adding friends to a conversation shares its history with them", async () => {
      const user3 = await createTestUser("channel3@test.com");
      await befriend(user1.id, user3.id);
      const { json: created } = await startConversation(user1, [user2.guid]);
      const channelId = created.channel.id;
      await apiFetch(baseUrl, `/message/channel/${channelId}`, {
        method: "POST",
        token: user2.token,
        body: { content: "said before you came" },
      });

      // user2 may add people too, but only their own friends: user3 is not one
      const stranger = await add(user2, channelId, [user3.guid]);
      assert.strictEqual(stranger.res.status, 403);

      const added = await add(user1, channelId, [user3.guid]);
      assert.strictEqual(added.res.status, 200, JSON.stringify(added.json));
      assert.deepStrictEqual(
        added.json.channel.members.map((member: any) => member.userId).sort(),
        [user1.id, user2.id, user3.id].sort(),
      );
      assert.ok(await listed(user3, channelId));
      const { json: history } = await apiFetch(baseUrl, `/message/channel/${channelId}`, { token: user3.token });
      assert.ok(history.items.some((message: any) => message.content === "said before you came"));

      // already in it
      const again = await add(user1, channelId, [user3.guid]);
      assert.strictEqual(again.json.error.code, "already_member");
    });

    it("only someone in the conversation can add to it, and only to a direct or group one", async () => {
      const user3 = await createTestUser("channel3@test.com");
      await befriend(user3.id, user1.id);
      await befriend(user3.id, user2.id);
      const { json: created } = await startConversation(user1, [user2.guid]);

      const outsider = await add(user3, created.channel.id, [user1.guid]);
      assert.strictEqual(outsider.res.status, 404);
      assert.strictEqual((await add(user3, testChannelId, [user1.guid])).res.status, 404);
      assert.strictEqual((await add(user1, created.channel.id, ["two"])).res.status, 404, "not a GUID names nobody");
      assert.strictEqual((await add(user1, created.channel.id, [])).res.status, 400);
    });
  });

  it("hiding a private channel is the member's own, and the next message shows it again", async () => {
    const { json: createJson } = await apiFetch(baseUrl, "/channel/private", {
      method: "POST",
      token: user1.token,
      body: { userGuids: [user2.guid] },
    });
    const privateChannelId = createJson.channel.id;
    const listed = async (user: { token: string }) => {
      const { json } = await apiFetch(baseUrl, "/channel/private", { token: user.token });
      return json.channels.find((channel: any) => channel.id === privateChannelId);
    };
    const hidden = (user: { token: string }, method: "PUT" | "DELETE", channelId = privateChannelId) =>
      apiFetch(baseUrl, `/channel/private/${channelId}/hidden`, { method, token: user.token });

    const hide = await hidden(user2, "PUT");
    assert.strictEqual(hide.res.status, 200);
    assert.ok(hide.json.hiddenAt);
    assert.ok((await listed(user2)).hiddenAt);
    // the other member is never told, not even through the member list
    const seenByUser1 = await listed(user1);
    assert.strictEqual(seenByUser1.hiddenAt, null);
    for (const member of seenByUser1.members) {
      assert.ok(!("hiddenAt" in member) && !("clearedAt" in member), JSON.stringify(member));
    }

    const message = await apiFetch(baseUrl, `/message/channel/${privateChannelId}`, {
      method: "POST",
      token: user1.token,
      body: { content: "still there?" },
    });
    assert.strictEqual(message.res.status, 200);
    assert.strictEqual((await listed(user2)).hiddenAt, null);

    assert.strictEqual((await hidden(user2, "PUT")).res.status, 200);
    const show = await hidden(user2, "DELETE");
    assert.strictEqual(show.res.status, 200);
    assert.strictEqual(show.json.hiddenAt, null);
    assert.strictEqual((await listed(user2)).hiddenAt, null);

    // someone outside it, and a server channel, are both not found
    const outsider = await createTestUser("channel3@test.com");
    assert.strictEqual((await hidden(outsider, "PUT")).res.status, 404);
    assert.strictEqual((await hidden(user1, "PUT", testChannelId)).res.status, 404);
  });

  // it("create channel without server id (should fail)", async () => {
  //   const { res, json } = await apiFetch(baseUrl, "/channel", {
  //     method: "POST",
  //     token: user1.token,
  //     body: { name: "orphan-channel" },
  //   });

  //   assert.strictEqual(res.status, 400);
  //   assert.strictEqual(json.error, "serverId and name are required");
  // });

  // it("create channel as non-member (should fail)", async () => {
  //   const { res, json } = await apiFetch(baseUrl, "/channel", {
  //     method: "POST",
  //     token: user2.token,
  //     body: {
  //       serverId: testServerId,
  //       name: "unauthorized-channel",
  //     },
  //   });

  //   assert.strictEqual(res.status, 403);
  //   assert.strictEqual(json.error, "not a member of this server");
  // });

  // it("create channel without permissions (should fail)", async () => {
  //   // add user2 as regular member
  //   const { ServerMember, ServerRole } = database;
  //   const memberRole = await ServerRole.findOne({ where: { serverId: testServerId, name: "Member" } });
  //   await ServerMember.create({ serverId: testServerId, userId: user2.id, roleId: memberRole.id });

  //   const { res, json } = await apiFetch(baseUrl, "/channel", {
  //     method: "POST",
  //     token: user2.token,
  //     body: {
  //       serverId: testServerId,
  //       name: "no-perms-channel",
  //     },
  //   });

  //   assert.strictEqual(res.status, 403);
  //   assert.strictEqual(json.error, "insufficient permissions to create channel");
  // });

  // it("invalid channel id (should fail)", async () => {
  //   const { res, json } = await apiFetch(baseUrl, "/channel/94499", {
  //     token: user1.token,
  //   });

  //   assert.strictEqual(res.status, 400);
  //   assert.strictEqual(json.error, "invalid channel id");
  // });
});
