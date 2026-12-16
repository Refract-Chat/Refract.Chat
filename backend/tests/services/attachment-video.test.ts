import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "mocha";

import AttachmentVideoService, { VideoPlaybackUnavailable } from "../../src/services/attachmentVideo";
import MediaService, { S3Store } from "../../src/services/media";
import FederationMedia from "../../src/federation/media";
import { ATTACHMENT_PLAYBACK_EXTENSION } from "../../src/lib/media";
import { FakeInstance, enableFederation, resetFederationStubs } from "../federation/fixtures";
import { withEnvironment } from "../helpers";
import { cleanupConfiguredMediaStorage, prepareConfiguredMediaStorage, S3_TEST_ENVIRONMENT } from "../storage";

describe("attachment playback cache lifecycle", () => {
  const webm = readFileSync(path.join(__dirname, "../../../docker/fixtures/playback.webm"));
  afterEach(resetFederationStubs);

  async function cachedVideo() {
    const remote = await new FakeInstance("remote.example").register();
    const media = await FederationMedia.upsertRef({
      guid: remote.guid("media"),
      mediaType: "message_attachment",
      extension: "webm",
      fileName: "clip.webm",
      size: webm.length,
    });
    assert.ok(
      await MediaService.getStoreInstance().save(media.mediaType, media.storageKey, media.extension, webm, "clip.webm"),
    );
    await media.update({ cachedAt: new Date(0), lastAccessedAt: new Date(0) });
    return media;
  }

  it("does not republish a converted file after federation evicts its original", async () => {
    enableFederation({ media: { prune: { daysSinceLastAccess: 1, maxOverallSizeGB: 0 } } });
    const media = await cachedVideo();
    const getById = MediaService.getById;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const atPublication = new Promise<void>((resolve) => {
      reached = resolve;
    });
    // Hold after conversion but before taking the cache publication lock.
    MediaService.getById = async (id) => {
      const snapshot = await getById.call(MediaService, id);
      if (id === media.id) {
        reached();
        await gate;
      }
      return snapshot;
    };
    const pending = AttachmentVideoService.open(media);
    void pending.catch(() => undefined);
    try {
      await Promise.race([
        atPublication,
        pending.then(() => {
          throw new Error("Conversion did not reach publication");
        }),
      ]);
      assert.equal((await FederationMedia.pruneCache()).unopened, 1);
      release();
      await assert.rejects(pending, VideoPlaybackUnavailable);
      assert.equal((await getById.call(MediaService, media.id)).cachedAt, null);
      await assert.rejects(MediaService.openStream(media, ATTACHMENT_PLAYBACK_EXTENSION));
    } finally {
      release();
      MediaService.getById = getById;
      await pending.catch(() => undefined);
    }
  });

  it("streams a completed MP4 into private S3 storage and removes both variants together", async () => {
    await withEnvironment(S3_TEST_ENVIRONMENT, async () => {
      await prepareConfiguredMediaStorage();
      try {
        enableFederation();
        const media = await cachedVideo();
        const playback = await AttachmentVideoService.open(media);
        const chunks: Buffer[] = [];
        for await (const chunk of playback.stream) chunks.push(Buffer.from(chunk));
        const bytes = Buffer.concat(chunks);
        assert.equal(bytes.length, playback.size);
        assert.match(bytes.subarray(0, 64).toString("utf8"), /ftyp/);
        await S3Store.assertPrivateStorage(true);
        assert.equal(await MediaService.deleteStorageObject(media), true);
        await assert.rejects(MediaService.openStream(media));
        await assert.rejects(MediaService.openStream(media, ATTACHMENT_PLAYBACK_EXTENSION));
      } finally {
        await cleanupConfiguredMediaStorage();
      }
    });
  });
});
