import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import {
  buildCustomEmojiKey,
  MAX_SOUNDBOARD_SOUNDS_PER_SERVER,
  MAX_SOUNDBOARD_SOUND_DURATION_MS,
  MAX_SOUNDBOARD_CATEGORIES,
  SocketEventType,
} from "@refract-chat/sdk";

import { createTestServer, createTestUser, apiFetch, setTestConfig, joinServer } from "../helpers";
import { TINY_PNG, uploadBinary } from "../images";
import database from "../../models";
import ConfigLibrary from "../../src/lib/config";
import CustomEmojiService from "../../src/services/customEmoji";
import SocketService from "../../src/services/socket";
import SoundboardService from "../../src/services/soundboard";

type TestUser = { id: number; guid: string; username: string; token: string };

let httpServer: http.Server;
let baseUrl: string;

const api = (path: string, user: TestUser, options: { method?: string; body?: unknown } = {}) =>
  apiFetch(baseUrl, path, { ...options, token: user.token } as any);

/** a tenth of a second of 8 kHz mono silence */
function makeWav(): Buffer {
  const samples = 800;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(16000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

describe("soundboard", () => {
  let owner: TestUser; // owns the server
  let member: TestUser; // an ordinary member
  let manager: TestUser; // a member whose role has manage_soundboard
  let outsider: TestUser; // not in the server
  let serverId: number;

  const upload = (user: TestUser, filename = "boop.wav", bytes = makeWav()) =>
    uploadBinary(baseUrl, user.token, "soundboard_sound", filename, bytes, "audio/wav");

  const addSound = async (user: TestUser, body: Record<string, unknown> = {}, server = serverId) => {
    const uploaded = await upload(user);
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json));
    return api(`/soundboard/server/${server}`, user, {
      method: "POST",
      body: { name: "Boop", durationMs: 100, mediaId: uploaded.json.media.id, ...body },
    });
  };

  const addEmoji = async (name: string, scope = 0) => {
    const uploaded = await uploadBinary(baseUrl, manager.token, "custom_emoji", "emoji.png", TINY_PNG);
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json));
    return CustomEmojiService.create({ name, mediaId: uploaded.json.media.id, createdBy: manager.id, serverId: scope });
  };

  const addCategory = (name: unknown, user = manager, server = serverId) =>
    api(`/soundboard/server/${server}/categories`, user, { method: "POST", body: { name } });

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    owner = await createTestUser("sound-owner@test.com");
    member = await createTestUser("sound-member@test.com");
    manager = await createTestUser("sound-manager@test.com");
    outsider = await createTestUser("sound-outsider@test.com");

    serverId = (await api("/server", owner, { method: "POST", body: { name: "Noisy" } })).json.server.id;
    for (const user of [member, manager]) {
      await joinServer(baseUrl, serverId, owner.token, user.token);
    }
    const { json: role } = await api(`/role/${serverId}`, owner, {
      method: "POST",
      body: { name: "DJs", permissions: { manage_soundboard: true } },
    });
    assert.ok(role.role?.id, JSON.stringify(role));
    await api(`/role/${serverId}/member/${manager.guid}`, owner, { method: "POST", body: { roleId: role.role.id } });
  });

  it("can be added to by the owner and by roles with manage_soundboard, and listed by any member", async () => {
    const created = await addSound(manager, { name: "Airhorn", emoji: "📯", volume: 80 });
    assert.equal(created.res.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.sound.name, "Airhorn");
    assert.equal(created.json.sound.emoji, "📯");
    assert.equal(created.json.sound.volume, 80);
    assert.match(created.json.sound.url, /^\/api\/v1\/media\/soundboard_sound\//);
    assert.equal((await addSound(owner, { name: "Drum" })).res.status, 201);
    assert.equal((await addSound(member, { name: "Nope" })).res.status, 403);

    const listed = await api(`/soundboard/server/${serverId}`, member);
    assert.equal(listed.res.status, 200);
    assert.deepEqual(
      listed.json.sounds.map((sound: any) => sound.name),
      ["Airhorn", "Drum"],
    );
    assert.equal((await api(`/soundboard/server/${serverId}`, outsider)).res.status, 403);

    // the file is linked, and served as audio
    const media = await database.Media.findOne({ where: { guid: created.json.sound.url.split("/").pop() } });
    assert.equal(media.status, "linked");
    const file = await fetch(`${baseUrl}${created.json.sound.url.replace(/^\/api\/v1/, "")}`);
    assert.equal(file.status, 200);
    assert.match(file.headers.get("content-type") ?? "", /^audio\//);
  });

  it("keeps instance emoji selections through creation, renaming, editing and clearing", async () => {
    const custom = await addEmoji("s".repeat(32));
    const key = buildCustomEmojiKey(custom.id);
    const created = await addSound(manager, { emoji: key });
    assert.equal(created.res.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.sound.emoji, key);

    await CustomEmojiService.rename(custom.id, "renamed-sound-emoji");
    const listed = await api(`/soundboard/server/${serverId}`, member);
    assert.equal(listed.json.sounds[0].emoji, key);
    const unchanged = await api(`/soundboard/server/${serverId}/${created.json.sound.id}`, manager, {
      method: "PATCH",
      body: { name: "Renamed sound" },
    });
    assert.equal(unchanged.res.status, 200, JSON.stringify(unchanged.json));
    assert.equal(unchanged.json.sound.emoji, key);

    const other = await addEmoji("another-sound-emoji");
    for (const emoji of [buildCustomEmojiKey(other.id), "📯", key, null, ""]) {
      const updated = await api(`/soundboard/server/${serverId}/${created.json.sound.id}`, manager, {
        method: "PATCH",
        body: { emoji },
      });
      assert.equal(updated.res.status, 200, JSON.stringify(updated.json));
      assert.equal(updated.json.sound.emoji, emoji || null);
    }
  });

  it("rejects missing, non-instance and malformed custom sound emojis on creation and update", async () => {
    const scoped = await addEmoji("server-only-emoji", serverId);
    const created = await addSound(manager);
    assert.equal(created.res.status, 201, JSON.stringify(created.json));
    for (const emoji of [
      buildCustomEmojiKey(scoped.id),
      "custom:999999",
      "custom:0",
      "custom:-1",
      "custom:1extra",
      "custom:9007199254740992",
      ":missing-emoji:",
    ]) {
      const added = await addSound(manager, { name: "Invalid emoji", emoji });
      assert.equal(added.res.status, 400, JSON.stringify({ emoji, response: added.json }));
      const updated = await api(`/soundboard/server/${serverId}/${created.json.sound.id}`, manager, {
        method: "PATCH",
        body: { emoji },
      });
      assert.equal(updated.res.status, 400, JSON.stringify({ emoji, response: updated.json }));
    }
    const listed = await api(`/soundboard/server/${serverId}`, member);
    assert.equal(listed.json.sounds.length, 1);
    assert.equal(listed.json.sounds[0].emoji, null);
  });

  it("only accepts real audio files", async () => {
    const png = await upload(manager, "boop.png", TINY_PNG);
    assert.equal(png.status, 400);
    const renamed = await upload(manager, "boop.mp3", TINY_PNG);
    assert.equal(renamed.status, 400);
    assert.match(renamed.json.error.message, /mp3/);
  });

  it("accepts clips up to the default length and M4A uploads and serves their audio MIME type", async () => {
    assert.equal((await addSound(manager, { durationMs: MAX_SOUNDBOARD_SOUND_DURATION_MS })).res.status, 201);
    const m4a = Buffer.alloc(24);
    m4a.writeUInt32BE(24, 0);
    m4a.write("ftypM4A ", 4, "ascii");
    const uploaded = await upload(manager, "clip.m4a", m4a);
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json));
    const created = await api(`/soundboard/server/${serverId}`, manager, {
      method: "POST",
      body: { name: "M4A clip", durationMs: 100, mediaId: uploaded.json.media.id },
    });
    assert.equal(created.res.status, 201, JSON.stringify(created.json));
    const file = await fetch(`${baseUrl}${created.json.sound.url.replace(/^\/api\/v1/, "")}`);
    assert.equal(file.status, 200);
    assert.match(file.headers.get("content-type") ?? "", /^audio\//);
    assert.equal((await upload(manager, "fake.m4a", TINY_PNG)).status, 400);
  });

  it("advertises and enforces configured soundboard limits", async () => {
    await setTestConfig({
      "soundboard.maxDurationSeconds": 20,
      "soundboard.maxFileSizeMb": 1,
      "soundboard.maxSoundsPerServer": 1,
      "soundboard.audioExtensions": ["wav"],
    });
    const config = ConfigLibrary.getSoundboardConfig();
    assert.deepEqual(config, {
      audioExtensions: ["wav"],
      maxDurationMs: 20_000,
      maxFileSizeBytes: 1024 * 1024,
      maxSoundsPerServer: 1,
    });
    const details = await api("/instance", manager);
    assert.equal(details.res.status, 200);
    assert.deepEqual(details.json.instanceDetails.uploads.soundboard, config);
    const large = Buffer.concat([makeWav(), Buffer.alloc(1024 * 1024)]);
    assert.equal((await upload(manager, "large.wav", large)).status, 413);
    assert.equal((await upload(manager, "clip.mp3", Buffer.from("ID3".padEnd(20, "x")))).status, 400);
    await setTestConfig({ "soundboard.maxFileSizeMb": 2 });
    assert.equal((await upload(manager, "large.wav", large)).status, 200);
    assert.equal((await addSound(manager, { durationMs: 20_001 })).res.status, 400);
    assert.equal((await addSound(manager, { durationMs: 20_000 })).res.status, 201);
    assert.equal((await addSound(manager, { name: "Over quota" })).res.status, 400);
  });

  it("checks names, emoji, volume, duration and whose upload it is", async () => {
    await addSound(manager, { name: "Unique" });
    for (const [body, pattern] of [
      [{ name: "" }, /name/],
      [{ name: "x".repeat(33) }, /at most 32/],
      [{ name: "unique" }, /already a sound/],
      [{ name: "Bad emoji", emoji: "abc" }, /emoji/],
      [{ name: "Loud", volume: 101 }, /Volume/],
      [{ name: "Long", durationMs: MAX_SOUNDBOARD_SOUND_DURATION_MS + 1 }, /at most 30 seconds/],
      [{ name: "Unknown length", durationMs: 0 }, /how long/],
    ] as const) {
      const { res, json } = await addSound(manager, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(json.error.message, pattern);
    }

    const theirs = await upload(member);
    const stolen = await api(`/soundboard/server/${serverId}`, manager, {
      method: "POST",
      body: { name: "Stolen", durationMs: 100, mediaId: theirs.json.media.id },
    });
    assert.equal(stolen.res.status, 400);

    const image = await uploadBinary(baseUrl, manager.token, "badge_icon", "x.png", TINY_PNG);
    const wrongType = await api(`/soundboard/server/${serverId}`, manager, {
      method: "POST",
      body: { name: "Picture", durationMs: 100, mediaId: image.json.media.id },
    });
    assert.equal(wrongType.res.status, 400);
  });

  it("holds a limited number of sounds", async () => {
    const media = await database.Media.findOne({ where: { mediaType: "soundboard_sound" } });
    const rows = Array.from({ length: MAX_SOUNDBOARD_SOUNDS_PER_SERVER }, (_, index) => ({
      guid: `sound-fill-${index}`,
      serverId,
      name: `Fill ${index}`,
      mediaId: media?.id ?? 1,
      durationMs: 100,
    }));
    await database.ServerSound.bulkCreate(rows);
    const { res, json } = await addSound(manager, { name: "One too many" });
    assert.equal(res.status, 400);
    assert.match(json.error.message, /at most/);
  });

  it("can be changed and removed only through its own server", async () => {
    const { json } = await addSound(manager, { name: "Original" });
    const soundId = json.sound.id;

    const otherServerId = (await api("/server", manager, { method: "POST", body: { name: "Mine" } })).json.server.id;
    assert.equal(
      (await api(`/soundboard/server/${otherServerId}/${soundId}`, manager, { method: "PATCH", body: { name: "X" } }))
        .res.status,
      404,
    );
    assert.equal(
      (await api(`/soundboard/server/${serverId}/${soundId}`, member, { method: "PATCH", body: { name: "X" } })).res
        .status,
      403,
    );

    const renamed = await api(`/soundboard/server/${serverId}/${soundId}`, manager, {
      method: "PATCH",
      body: { name: "Renamed", volume: 50 },
    });
    assert.equal(renamed.res.status, 200);
    assert.equal(renamed.json.sound.name, "Renamed");
    assert.equal(renamed.json.sound.volume, 50);

    const sound = await database.ServerSound.findByPk(soundId);
    assert.equal(
      (await api(`/soundboard/server/${serverId}/${soundId}`, manager, { method: "DELETE" })).res.status,
      200,
    );
    assert.equal(await database.ServerSound.count({ where: { id: soundId } }), 0);
    assert.equal(await database.Media.count({ where: { id: sound.mediaId } }), 0);
  });

  it("goes away with its server", async () => {
    await addSound(manager, { name: "Local" });
    assert.equal((await addCategory("Reactions")).res.status, 201);
    const { res } = await api(`/server/${serverId}`, owner, { method: "DELETE" });
    assert.equal(res.status, 200);
    assert.equal(await database.ServerSound.count({ where: { serverId } }), 0);
    assert.equal(await database.ServerSoundCategory.count({ where: { serverId } }), 0);
  });

  it("keeps empty categories, assigns sounds, and moves sounds out when their category is removed", async () => {
    const events: any[] = [];
    const emit = SocketService.emitToServer;
    SocketService.emitToServer = async (id, event, data) => {
      if (id === serverId && event === SocketEventType.SOUNDBOARD_UPDATED) events.push(data);
    };
    try {
      const created = await addCategory(" Reactions ");
      assert.equal(created.res.status, 201, JSON.stringify(created.json));
      const category = created.json.category;
      assert.equal(category.name, "Reactions");
      assert.match(category.guid, /^soundcategory:/);
      assert.equal(category.serverId, serverId);
      const empty = await api(`/soundboard/server/${serverId}`, member);
      assert.deepEqual(empty.json.categories, [category]);
      assert.deepEqual(empty.json.sounds, []);
      assert.deepEqual(events.at(-1).categories, [category]);

      const added = await addSound(manager, { categoryId: category.id });
      assert.equal(added.res.status, 201, JSON.stringify(added.json));
      const soundId = added.json.sound.id;
      assert.equal(added.json.sound.categoryId, category.id);
      const soundPath = `/soundboard/server/${serverId}/${soundId}`;
      assert.equal(
        (await api(soundPath, manager, { method: "PATCH", body: { name: "Renamed" } })).json.sound.categoryId,
        category.id,
      );
      assert.equal(
        (await api(soundPath, manager, { method: "PATCH", body: { categoryId: null } })).json.sound.categoryId,
        null,
      );
      assert.equal(
        (await api(soundPath, manager, { method: "PATCH", body: { categoryId: category.id } })).json.sound.categoryId,
        category.id,
      );

      const categoryPath = `/soundboard/server/${serverId}/categories/${category.id}`;
      const renamed = await api(categoryPath, manager, { method: "PATCH", body: { name: "Celebrations" } });
      assert.equal(renamed.res.status, 200, JSON.stringify(renamed.json));
      assert.equal(renamed.json.category.name, "Celebrations");
      assert.equal(events.at(-1).categories[0].name, "Celebrations");
      assert.equal(events.at(-1).sounds[0].categoryId, category.id);
      assert.equal((await api(categoryPath, manager, { method: "DELETE" })).res.status, 200);
      assert.deepEqual(events.at(-1).categories, []);
      assert.equal(events.at(-1).sounds[0].categoryId, null);
      const retained = await database.ServerSound.findByPk(soundId);
      assert.ok(retained, "removing a group preserves its sounds");
      assert.equal((await database.Media.findByPk(retained.mediaId)).status, "linked");
    } finally {
      SocketService.emitToServer = emit;
    }
  });

  it("requires soundboard management permission and refuses another server's category", async () => {
    const category = (await addCategory("Local")).json.category;
    assert.equal((await addCategory("Denied", member)).res.status, 403);
    const ownPath = `/soundboard/server/${serverId}/categories/${category.id}`;
    for (const method of ["PATCH", "DELETE"]) {
      assert.equal((await api(ownPath, member, { method, body: { name: "No" } })).res.status, 403);
    }
    const otherId = (await api("/server", manager, { method: "POST", body: { name: "Other sounds" } })).json.server.id;
    const otherCategory = (await addCategory("Other", manager, otherId)).json.category;
    const wrongPath = `/soundboard/server/${otherId}/categories/${category.id}`;
    for (const method of ["PATCH", "DELETE"]) {
      assert.equal((await api(wrongPath, manager, { method, body: { name: "No" } })).res.status, 404);
    }
    assert.equal((await addSound(manager, { categoryId: otherCategory.id })).res.status, 400);
    const soundId = (await addSound(manager, { categoryId: category.id })).json.sound.id;
    for (const categoryId of [otherCategory.id, 999999, -1, 1.5, String(category.id), false]) {
      assert.equal(
        (await api(`/soundboard/server/${serverId}/${soundId}`, manager, { method: "PATCH", body: { categoryId } })).res
          .status,
        400,
      );
    }
    assert.equal((await database.ServerSound.findByPk(soundId)).categoryId, category.id);
  });

  it("finishes a slow category snapshot before publishing a newer board", async () => {
    const category = (await addCategory("Before")).json.category;
    const sound = (await addSound(manager, { categoryId: category.id })).json.sound;
    const originalList = SoundboardService.list;
    const originalCategories = SoundboardService.listCategories;
    const originalEmit = SocketService.emitToServer;
    const deferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const firstRead = deferred();
    const releaseFirst = deferred();
    let categories = [category];
    let reads = 0;
    const announcedNames: string[] = [];
    const pending: Promise<any>[] = [];
    SoundboardService.list = async () => [sound];
    SoundboardService.listCategories = async () => {
      const snapshot = [...categories];
      if (++reads === 1) {
        firstRead.resolve();
        await releaseFirst.promise;
      }
      return snapshot;
    };
    SocketService.emitToServer = async (id, event, data: any) => {
      if (id === serverId && event === SocketEventType.SOUNDBOARD_UPDATED) announcedNames.push(data.categories[0].name);
    };
    try {
      // Model a completed rename arriving while the previous category read is delayed.
      pending.push((SoundboardService as any).announce(serverId, sound.id));
      await firstRead.promise;
      categories = [{ ...category, name: "After" }];
      pending.push((SoundboardService as any).announce(serverId, sound.id));
      // All unblocked reads and emissions can finish before releasing the old read.
      await new Promise<void>((resolve) => setImmediate(resolve));
      releaseFirst.resolve();
      const results = await Promise.all(pending);
      assert.deepEqual(announcedNames, ["Before", "After"]);
      assert.ok(
        results.every((result) => result.id === sound.id),
        "each caller still receives its requested sound",
      );
    } finally {
      releaseFirst.resolve();
      await Promise.allSettled(pending);
      SoundboardService.list = originalList;
      SoundboardService.listCategories = originalCategories;
      SocketService.emitToServer = originalEmit;
    }
  });

  it("validates category names, prevents duplicates and bounds the category count", async () => {
    const first = (await addCategory("Existing")).json.category;
    for (const name of ["", "   ", "x".repeat(33), "existing", 42, "two\nlines"]) {
      assert.equal((await addCategory(name)).res.status, 400, String(name));
    }
    const second = (await addCategory("Another")).json.category;
    assert.equal(
      (
        await api(`/soundboard/server/${serverId}/categories/${second.id}`, manager, {
          method: "PATCH",
          body: { name: "EXISTING" },
        })
      ).res.status,
      400,
    );
    const listed = await api(`/soundboard/server/${serverId}`, member);
    // new categories go last, whatever their name
    assert.deepEqual(
      listed.json.categories.map((entry: any) => entry.id),
      [first.id, second.id],
    );
    await database.ServerSoundCategory.bulkCreate(
      Array.from({ length: MAX_SOUNDBOARD_CATEGORIES - 2 }, (_, index) => ({
        guid: `soundcategory-limit-${index}`,
        serverId,
        name: `Group ${index}`,
      })),
    );
    assert.equal((await addCategory("Too many")).res.status, 400);
  });

  it("reorders categories, including where Uncategorized goes, for managers only", async () => {
    const first = (await addCategory("First")).json.category;
    const second = (await addCategory("Second")).json.category;
    const orderPath = `/soundboard/server/${serverId}/categories/order`;
    const reorder = (order: unknown, user = manager) => api(orderPath, user, { method: "PUT", body: { order } });
    const board = async () => (await api(`/soundboard/server/${serverId}`, member)).json;

    assert.equal((await board()).uncategorizedPosition, undefined);
    assert.equal((await reorder([null, second.id, first.id], member)).res.status, 403);
    for (const order of [
      [second.id, first.id],
      [null, null, second.id, first.id],
      [null, second.id],
      [null, second.id, second.id],
      [null, second.id, first.id, 999999],
      "nope",
    ]) {
      assert.equal((await reorder(order)).res.status, 400, JSON.stringify(order));
    }

    assert.equal((await reorder([null, second.id, first.id])).res.status, 200);
    let listed = await board();
    assert.deepEqual(
      listed.categories.map((entry: any) => entry.id),
      [second.id, first.id],
    );
    assert.equal(listed.uncategorizedPosition, 0);

    const third = (await addCategory("Third")).json.category;
    assert.equal((await reorder([second.id, null, first.id])).res.status, 400, "a category added since is missing");
    assert.equal((await reorder([second.id, null, first.id, third.id])).res.status, 200);
    listed = await board();
    assert.deepEqual(
      listed.categories.map((entry: any) => entry.id),
      [second.id, first.id, third.id],
    );
    assert.equal(listed.uncategorizedPosition, 1);

    const otherId = (await api("/server", manager, { method: "POST", body: { name: "Other order" } })).json.server.id;
    const foreign = (await addCategory("Foreign", manager, otherId)).json.category;
    assert.equal((await reorder([foreign.id, null, second.id, first.id, third.id])).res.status, 400);
  });

  it("is recorded in the audit log", async () => {
    await addSound(manager, { name: "Logged" });
    const entries = await database.ServerAuditLog.findAll({ where: { serverId }, order: [["id", "ASC"]] });
    const created = entries.find((entry: any) => entry.action === "soundboard_create");
    assert.equal(created?.targetName, "Logged");
  });
});
