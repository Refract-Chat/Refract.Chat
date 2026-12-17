import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { MediaType } from "@refract-chat/sdk";
import MediaService, { LocalStore } from "../../src/services/media";
import ProfileVideoService from "../../src/services/profileVideo";
import { createTestUser, setTestConfig } from "../helpers";
import { makeWebm } from "../images";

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
    const current = path.join(directory, LocalStore.getFileName(media.storageKey, media.extension));
    const orphan = path.join(directory, `orphan-${media.id}.png`);
    await fs.writeFile(orphan, "orphan");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await fs.utimes(orphan, old, old);
    return { media, current, orphan };
  }

  it("previews changes, deletes unreferenced files, and keeps current uploads", async () => {
    const { media, current, orphan } = await fixture();
    const dry = await MediaService.pruneLocalStorage(false);
    assert.ok(dry.orphaned.includes(`${media.mediaType}/${path.basename(orphan)}`));
    assert.strictEqual(await fs.readFile(orphan, "utf8"), "orphan");
    const applied = await MediaService.pruneLocalStorage(true);
    assert.deepStrictEqual(applied.failed, []);
    assert.strictEqual(await fs.readFile(current, "utf8"), "image");
    await assert.rejects(fs.stat(orphan), { code: "ENOENT" });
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
});
