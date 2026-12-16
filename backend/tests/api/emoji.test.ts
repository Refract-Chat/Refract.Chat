import { describe, it, before, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import AdmZip from "adm-zip";

import { createTestServer, createTestUser, apiFetch } from "../helpers";
import UserService from "../../src/services/user";
import EmojiPackImportService, { deriveEmojiName } from "../../src/services/emojiPackImport";
import MediaService, { LocalStore } from "../../src/services/media";
import CustomEmojiService from "../../src/services/customEmoji";
import database from "../../models";
import { MediaType } from "@refract-chat/sdk";
import { generateGuid } from "../../src/lib/utils";

let httpServer: http.Server;
let baseUrl: string;

let admin: { id: number; guid: string; username: string; token: string };
let member: { id: number; guid: string; username: string; token: string };

// smallest valid png
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const asDataUrl = (buffer: Buffer, mime: string) => `data:${mime};base64,${buffer.toString("base64")}`;

/** the api returns packs; most assertions only care about the emoji in them */
const allEmojis = (json: any) => (json.packs ?? []).flatMap((pack: any) => pack.emojis ?? []);

function buildPack(entries: { name: string; contents?: Buffer }[]): Buffer {
  const zip = new AdmZip();
  entries.forEach((entry) => zip.addFile(entry.name, entry.contents ?? PNG_BYTES));
  return zip.toBuffer();
}

describe("custom emoji", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  beforeEach(async () => {
    admin = await createTestUser("emoji-admin@test.com");
    member = await createTestUser("emoji-member@test.com");
    await UserService.setInstanceRole(admin.id, "ADMIN");
  });

  describe("name derivation", () => {
    it("strips the pack id prefix and keeps hyphens", () => {
      // emote packs ship `<id>-<name>.<ext>`
      assert.strictEqual(deriveEmojiName("5450-pepe-dab.png"), "pepe-dab");
      assert.strictEqual(deriveEmojiName("352886-crazy-happy.gif"), "crazy-happy");
      assert.strictEqual(deriveEmojiName("795083-pepehappy.png"), "pepehappy");
    });

    it("keeps a name that has no id prefix", () => {
      assert.strictEqual(deriveEmojiName("pepega.png"), "pepega");
    });

    it("folds unusable characters and rejects what is left if too short", () => {
      assert.strictEqual(deriveEmojiName("my emote!.png"), "my-emote");
      assert.strictEqual(deriveEmojiName("!!.png"), null);
    });

    it("uses only the basename so an archive path cannot escape", () => {
      assert.strictEqual(deriveEmojiName("../../etc/passwd.png"), "passwd");
      assert.strictEqual(deriveEmojiName("nested/dir/1234-inner.png"), "inner");
    });
  });

  it("imports a zip archive and names each emoji from its file", async () => {
    const pack = buildPack([{ name: "5450-pepe-dab.png" }, { name: "352886-crazy-happy.gif" }]);

    const { res, json } = await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: { archiveBase64: asDataUrl(pack, "application/zip") },
    });

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(json.imported.sort(), ["crazy-happy", "pepe-dab"]);
    assert.strictEqual(allEmojis(json).length, 2);
    assert.ok(
      allEmojis(json).every((emoji: any) => emoji.media && emoji.media.url),
      "each imported emoji resolves to an image",
    );
    assert.strictEqual(json.packs.length, 1, "one import creates one pack");
  });

  it("is idempotent, so re-importing the same pack adds nothing", async () => {
    const pack = buildPack([{ name: "5450-pepe-dab.png" }]);
    const body = { archiveBase64: asDataUrl(pack, "application/zip") };

    await apiFetch(baseUrl, "/emoji/import", { method: "POST", token: admin.token, body });
    const { json } = await apiFetch(baseUrl, "/emoji/import", { method: "POST", token: admin.token, body });

    assert.deepStrictEqual(json.imported, []);
    assert.deepStrictEqual(json.skippedExisting, ["pepe-dab"]);
    assert.strictEqual(allEmojis(json).length, 1, "no duplicate was created");
  });

  it("imports a batch of loose images", async () => {
    const { res, json } = await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: {
        files: [
          { filename: "9999-first-one.png", fileBase64: asDataUrl(PNG_BYTES, "image/png") },
          { filename: "second.gif", fileBase64: asDataUrl(PNG_BYTES, "image/gif") },
        ],
      },
    });

    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(json.imported.sort(), ["first-one", "second"]);
  });

  it("skips unusable entries without failing the whole import", async () => {
    const pack = buildPack([
      { name: "5450-pepe-dab.png" },
      { name: "readme.txt", contents: Buffer.from("not an image") },
      { name: "empty.png", contents: Buffer.alloc(0) },
    ]);

    const { json } = await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: { archiveBase64: asDataUrl(pack, "application/zip") },
    });

    assert.deepStrictEqual(json.imported, ["pepe-dab"], "the good entry still lands");
    assert.strictEqual(json.skippedInvalid.length, 2);

    const reasons = json.skippedInvalid.map((entry: any) => entry.reason).join(" ");
    assert.ok(reasons.includes("unsupported file type"));
    assert.ok(reasons.includes("empty file"));
  });

  it("rejects a malformed archive", async () => {
    const { res, json } = await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: { archiveBase64: "not-base64!!" },
    });

    assert.strictEqual(res.status, 400);
    assert.match(json.error.message, /not valid base64/);
  });

  it("refuses an import from a user who is not an instance admin", async () => {
    const pack = buildPack([{ name: "5450-pepe-dab.png" }]);

    const { res } = await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: member.token,
      body: { archiveBase64: asDataUrl(pack, "application/zip") },
    });

    assert.strictEqual(res.status, 403);
  });

  it("lets any authenticated user read the emoji list", async () => {
    await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: { archiveBase64: asDataUrl(buildPack([{ name: "5450-pepe-dab.png" }]), "application/zip") },
    });

    const { res, json } = await apiFetch(baseUrl, "/emoji", { token: member.token });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(allEmojis(json).length, 1);
    assert.strictEqual(allEmojis(json)[0].name, "pepe-dab");
    assert.strictEqual(allEmojis(json)[0].serverId, 0, "instance-wide scope");
  });

  it("deletes an emoji", async () => {
    const { json: imported } = await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: { archiveBase64: asDataUrl(buildPack([{ name: "5450-pepe-dab.png" }]), "application/zip") },
    });

    const emojiId = allEmojis(imported)[0].id;

    const { res } = await apiFetch(baseUrl, `/emoji/${emojiId}`, { method: "DELETE", token: admin.token });
    assert.strictEqual(res.status, 200);

    const { json: after } = await apiFetch(baseUrl, "/emoji", { token: admin.token });
    assert.deepStrictEqual(allEmojis(after), []);
  });

  it("re-imports a pack after it was deleted instead of reporting its emoji as present", async () => {
    const archive = asDataUrl(
      buildPack([{ name: "5450-pepe-dab.png" }, { name: "12-pepe-laugh.png" }]),
      "application/zip",
    );
    const importPack = () =>
      apiFetch(baseUrl, "/emoji/import", {
        method: "POST",
        token: admin.token,
        body: { archiveBase64: archive, filename: "1-pepe-emojigg-pack.zip" },
      });

    const { json: first } = await importPack();
    const { res } = await apiFetch(baseUrl, `/emoji/pack/${first.packs[0].id}`, {
      method: "DELETE",
      token: admin.token,
    });
    assert.strictEqual(res.status, 200);

    const { json: second } = await importPack();
    assert.deepStrictEqual([...second.imported].sort(), ["pepe-dab", "pepe-laugh"]);
    assert.deepStrictEqual(second.skippedExisting, []);
    assert.strictEqual(allEmojis(second).length, 2);
  });

  it("adds an import to an existing pack chosen by id, and refuses one that has gone", async () => {
    const importInto = (body: Record<string, unknown>) =>
      apiFetch(baseUrl, "/emoji/import", { method: "POST", token: admin.token, body });

    const { json: first } = await importInto({
      archiveBase64: asDataUrl(buildPack([{ name: "1-cat-wave.png" }]), "application/zip"),
      filename: "cats.zip",
    });
    const cats = first.packs[0];

    // an archive named after something else still lands in the chosen pack
    const { res, json } = await importInto({
      archiveBase64: asDataUrl(buildPack([{ name: "2-cat-nod.png" }]), "application/zip"),
      filename: "dogs.zip",
      packId: cats.id,
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.packName, cats.name);
    assert.strictEqual(json.packs.length, 1);
    assert.deepStrictEqual(json.packs[0].emojis.map((emoji: any) => emoji.name).sort(), ["cat-nod", "cat-wave"]);

    const { json: images } = await importInto({
      files: [{ filename: "cat-blink.png", fileBase64: asDataUrl(PNG_BYTES, "image/png") }],
      packName: "Ignored",
      packId: cats.id,
    });
    assert.deepStrictEqual(images.imported, ["cat-blink"]);
    assert.strictEqual(images.packs.length, 1, "the pack name is ignored when a pack is chosen");

    const files = [{ filename: "cat-sleep.png", fileBase64: asDataUrl(PNG_BYTES, "image/png") }];
    const gone = await importInto({ files, packId: cats.id + 1000 });
    assert.strictEqual(gone.res.status, 404);
    for (const packId of [0, -1, 1.5, "cats"]) {
      assert.strictEqual((await importInto({ files, packId })).res.status, 400, JSON.stringify(packId));
    }
    const binary = await fetch(`${baseUrl}/emoji/import?kind=image&filename=a.png&packId=abc`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${admin.token}` },
      body: PNG_BYTES,
    });
    assert.strictEqual(binary.status, 400);

    const { json: after } = await apiFetch(baseUrl, "/emoji", { token: admin.token });
    assert.strictEqual(after.packs.length, 1, "no pack was created by a refused import");
  });

  it("exports a pack as a zip that imports back to the same emoji names", async () => {
    // `1-up` is a name an import would read as an id prefix if exported bare
    const { json: imported } = await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: {
        archiveBase64: asDataUrl(buildPack([{ name: "5450-pepe-dab.png" }, { name: "0-1-up.png" }]), "application/zip"),
        filename: "Frogs.zip",
      },
    });
    const pack = imported.packs[0];
    assert.deepStrictEqual(pack.emojis.map((emoji: any) => emoji.name).sort(), ["1-up", "pepe-dab"]);

    const exportPath = `/emoji/pack/${pack.id}/export`;
    assert.strictEqual((await apiFetch(baseUrl, exportPath, { token: member.token })).res.status, 403);
    assert.strictEqual(
      (await apiFetch(baseUrl, `/emoji/pack/${pack.id + 1000}/export`, { token: admin.token })).res.status,
      404,
    );

    const { res, buffer } = await apiFetch(baseUrl, exportPath, { token: admin.token });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get("content-type"), "application/zip");
    assert.match(res.headers.get("content-disposition"), /filename\*=UTF-8''Frogs\.zip/);

    const archive = Buffer.from(buffer);
    const entries = new AdmZip(archive).getEntries();
    assert.deepStrictEqual(entries.map((entry) => entry.entryName).sort(), ["0-1-up.png", "pepe-dab.png"]);
    assert.ok(
      entries.every((entry) => entry.header.method === 0 && entry.getData().length > 0),
      "images are stored",
    );

    await apiFetch(baseUrl, `/emoji/pack/${pack.id}`, { method: "DELETE", token: admin.token });
    const { json: restored } = await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: { archiveBase64: asDataUrl(archive, "application/zip"), filename: "Frogs.zip" },
    });
    assert.deepStrictEqual([...restored.imported].sort(), ["1-up", "pepe-dab"]);
    assert.strictEqual(restored.packName, "Frogs");
  });

  it("leaves an image missing from storage out of an export instead of failing it", async () => {
    const { json } = await apiFetch(baseUrl, "/emoji/import", {
      method: "POST",
      token: admin.token,
      body: { archiveBase64: asDataUrl(buildPack([{ name: "kept.png" }, { name: "lost.png" }]), "application/zip") },
    });
    const lost = await database.CustomEmoji.findOne({ where: { name: "lost" } });
    const media = await database.Media.findByPk(lost.mediaId);
    await LocalStore.delete(media.mediaType, media.guid, media.extension);

    const exported = await EmojiPackImportService.exportArchive(json.packs[0].id);
    assert.deepStrictEqual(exported!.missing, ["lost"]);
    assert.deepStrictEqual(
      new AdmZip(exported!.archive).getEntries().map((entry) => entry.entryName),
      ["kept.png"],
    );
  });

  it("stores files under a name without the guid's colon", async () => {
    // NTFS reads `media:<uuid>.png` as a hidden stream of a file named `media`
    const name = LocalStore.getFileName("media:0b7c1e9a-2f4d-4c1a-9e8b-5d6f7a8b9c0d", "png");
    assert.strictEqual(name, "media_0b7c1e9a-2f4d-4c1a-9e8b-5d6f7a8b9c0d.png");
  });

  it("allows only one concurrent emoji to claim an upload", async () => {
    const media = await MediaService.createPendingMedia(admin.id, MediaType.CUSTOM_EMOJI, PNG_BYTES, "claim.png");
    const results = await Promise.allSettled(
      ["first-claim", "second-claim"].map((name) =>
        CustomEmojiService.create({ name, mediaId: media.id, createdBy: admin.id }),
      ),
    );
    assert.strictEqual(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.strictEqual(await database.CustomEmoji.count({ where: { mediaId: media.id } }), 1);
    assert.strictEqual((await media.reload()).status, "linked");
  });

  it("keeps a legacy shared image until its last emoji is deleted", async () => {
    const media = await MediaService.createPendingMedia(admin.id, MediaType.CUSTOM_EMOJI, PNG_BYTES, "shared.png");
    const first = await CustomEmojiService.create({ name: "shared-first", mediaId: media.id, createdBy: admin.id });
    const second = await database.CustomEmoji.create({
      guid: generateGuid("emoji"),
      name: "shared-second",
      mediaId: media.id,
      createdBy: admin.id,
      serverId: 0,
    });
    await CustomEmojiService.remove(first.id);
    assert.strictEqual((await media.reload()).status, "linked");
    await LocalStore.getLocalFilePath(media.mediaType, media.guid, media.extension);
    await CustomEmojiService.remove(second.id);
    assert.strictEqual(await database.Media.findByPk(media.id), null);
    await assert.rejects(LocalStore.getLocalFilePath(media.mediaType, media.guid, media.extension), { code: "ENOENT" });
  });
});
