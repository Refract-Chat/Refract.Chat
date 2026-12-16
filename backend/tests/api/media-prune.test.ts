import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { MediaType } from "@refract-chat/sdk";
import MediaService, { LocalStore } from "../../src/services/media";
import ProfileVideoService from "../../src/services/profileVideo";
import { createTestUser, setTestConfig } from "../helpers";
import { makeWebm } from "../images";
import database from "../../models";

describe("local media reconciliation", () => {
  async function fixture() {
    const user = await createTestUser("prune@test.com");
    const media = await MediaService.createPendingMedia(
      user.id,
      MediaType.CUSTOM_EMOJI,
      Buffer.from("image"),
      "image.png",
    );
    const directory = path.join(await LocalStore.getUploadsDir(), media.mediaType);
    // These uploads predate instance-qualified GUIDs: their bytes stay under the
    // older `media:<uuid>` storage key. A two-colon modern key cannot represent
    // the historical single-colon NTFS stream we are migrating.
    const uploaded = path.join(directory, LocalStore.getFileName(media.storageKey, media.extension));
    media.storageKey = `media:${media.guid.split(":").at(-1)}`;
    await database.Media.update({ storageKey: media.storageKey }, { where: { id: media.id } });
    const current = path.join(directory, LocalStore.getFileName(media.storageKey, media.extension));
    await fs.rename(uploaded, current);
    const legacy = path.join(directory, LocalStore.getLegacyFileName(media.storageKey, media.extension));
    // Legacy colon paths are NTFS streams on Windows; copyFile cannot create
    // them. Use ordinary byte I/O, as the migration itself does.
    await fs.writeFile(legacy, await fs.readFile(current));
    await fs.unlink(current);
    const orphan = path.join(directory, `orphan-${media.id}.png`);
    await fs.writeFile(orphan, "orphan");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await fs.utimes(orphan, old, old);
    return { media, current, legacy, orphan };
  }

  it("previews changes, migrates legacy bytes, and keeps current uploads", async () => {
    const { media, current, legacy, orphan } = await fixture();
    const dry = await MediaService.pruneLocalStorage(false);
    assert.ok(dry.moved.includes(`${media.mediaType}/${path.basename(legacy)}`));
    assert.ok(dry.orphaned.includes(`${media.mediaType}/${path.basename(orphan)}`));
    assert.strictEqual(await fs.readFile(legacy, "utf8"), "image");
    assert.strictEqual(await fs.readFile(orphan, "utf8"), "orphan");
    await assert.rejects(fs.stat(current), { code: "ENOENT" });
    const applied = await MediaService.pruneLocalStorage(true);
    assert.deepStrictEqual(applied.failed, []);
    assert.strictEqual(await fs.readFile(current, "utf8"), "image");
    await assert.rejects(fs.stat(orphan), { code: "ENOENT" });
    await MediaService.pruneLocalStorage(true);
    assert.strictEqual(await fs.readFile(current, "utf8"), "image");
  });

  it("keeps the poster stored beside a video profile picture", async function () {
    const clip = makeWebm();
    if (!clip || !(await ProfileVideoService.isAvailable())) this.skip();
    const user = await createTestUser("prune-video@test.com");
    await setTestConfig({ "profiles.videoImages": true });
    const media = await MediaService.createPendingMedia(user.id, MediaType.USER_ICON, clip!, "me.webm");
    const directory = path.join(await LocalStore.getUploadsDir(), media.mediaType);
    const poster = path.join(directory, LocalStore.getFileName(media.guid, "poster.webp"));
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await fs.utimes(poster, old, old);

    const report = await MediaService.pruneLocalStorage(true);
    assert.ok(!report.orphaned.some((name) => name.endsWith(path.basename(poster))));
    assert.ok((await fs.stat(poster)).size > 0);
  });

  it("keeps possible stream hosts when a legacy file cannot be inspected", async () => {
    const { legacy, orphan } = await fixture();
    const originalStat = fs.stat;
    fs.stat = (async (...args: Parameters<typeof fs.stat>) => {
      if (args[0] === legacy) throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      return (originalStat as any)(...args);
    }) as typeof fs.stat;
    try {
      const report = await MediaService.pruneLocalStorage(true);
      assert.ok(report.failed.some((name) => name.endsWith(path.basename(legacy))));
      assert.strictEqual(await fs.readFile(orphan, "utf8"), "orphan");
      assert.strictEqual(await fs.readFile(legacy, "utf8"), "image");
    } finally {
      fs.stat = originalStat;
    }
  });
});
