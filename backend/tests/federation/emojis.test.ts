import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import { emojiToken, parseEmojis, replaceEmojiTokens } from "@refract-chat/sdk";

import database from "../../models";
import FederationMessages from "../../src/federation/messages";
import FederationMedia from "../../src/federation/media";
import { FederationRequestError } from "../../src/federation/client";
import CustomEmojiService from "../../src/services/customEmoji";
import EmojiPackService from "../../src/services/emojiPack";
import MediaService from "../../src/services/media";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { makeAnimatedGif, TINY_PNG } from "../images";
import { captureFederation, enableFederation, FakeInstance, resetFederationStubs } from "./fixtures";
import { MAX_MESSAGE_CONTENT_LENGTH } from "../../src/federation/schema";
import storage from "../../src/redis/redis";

describe("federation: inline emoji", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let remote: FakeInstance;
  let alice: Awaited<ReturnType<typeof createTestUser>>;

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
    alice = await createTestUser("emoji-federation@test.example");
  });
  afterEach(resetFederationStubs);

  async function localEmoji(name = "party") {
    const media = await MediaService.createPendingMedia(alice.id, "custom_emoji", TINY_PNG, "party.png");
    const pack = await EmojiPackService.findOrCreateByName({ name: "Local", createdBy: alice.id });
    const emoji = await CustomEmojiService.create({ name, mediaId: media.id, createdBy: alice.id, packId: pack.id });
    return { media, emoji };
  }

  function serveEmoji(guid: string, extension: string, bytes: Buffer = TINY_PNG) {
    return captureFederation((_domain, _method, _path, options) =>
      options.bytes
        ? bytes
        : {
            media: { guid, mediaType: "custom_emoji", extension, fileName: null, size: bytes.length },
          },
    );
  }

  it("qualifies local shortcodes and keeps a different instance's identically named image", async () => {
    const { media } = await localEmoji();
    const wire = await FederationMessages.contentToWire("hello :PARTY: 😀 `:party:`");
    assert.equal(parseEmojis(wire)[0].mediaGuid, media.guid);
    assert.ok(wire.endsWith("😀 `:party:`"));
    assert.equal(await FederationMessages.contentToWire(wire), wire, "forwarding does not replace the source");

    const foreignGuid = remote.guid("media");
    const foreign = emojiToken({ name: "party", mediaGuid: foreignGuid, extension: "gif" });
    serveEmoji(foreignGuid, "gif");
    assert.equal(await FederationMessages.contentFromWire(foreign), foreign);
    const copy = await database.Media.findOne({ where: { guid: foreignGuid } });
    assert.equal(copy.mediaType, "custom_emoji");
    assert.equal(copy.instanceId, remote.row.id);
    assert.equal(copy.extension, "gif");
    assert.equal(await database.CustomEmoji.count(), 1, "foreign images do not enter local packs");
    assert.equal(await FederationMessages.contentToWire(foreign), foreign);
  });

  it("preserves legacy and unknown shortcodes as labels without substituting a local collision", async () => {
    await localEmoji();
    const content = await FederationMessages.contentFromWire(":party: :missing: 😀");
    assert.deepEqual(
      parseEmojis(content).map((emoji) => [emoji.name, emoji.mediaGuid]),
      [
        ["party", null],
        ["missing", null],
      ],
    );
    assert.equal(await database.Media.count(), 1);
    const unknown = await FederationMessages.contentToWire(":missing:");
    assert.equal(parseEmojis(unknown)[0].mediaGuid, null);
    const oldRemoteHistory = await FederationMessages.contentToWire(":party:", "remote.example");
    assert.equal(
      parseEmojis(oldRemoteHistory)[0].mediaGuid,
      null,
      "relaying old remote history cannot borrow a local image",
    );
  });

  it("caches animated emoji bytes through the typed signed source endpoint", async () => {
    const bytes = await makeAnimatedGif();
    const guid = remote.guid("media");
    serveEmoji(guid, "gif", bytes);
    await FederationMessages.contentFromWire(emojiToken({ name: "party", mediaGuid: guid, extension: "gif" }));
    const { requests } = captureFederation((domain, method, path, options) => {
      assert.equal(domain, "remote.example");
      assert.equal(method, "GET");
      assert.equal(path, `/media/custom_emoji/${encodeURIComponent(guid)}`);
      assert.equal(options.bytes, true);
      return bytes;
    });
    for (let read = 0; read < 2; read++) {
      const response = await apiFetch(env.baseUrl, `/media/custom_emoji/${encodeURIComponent(guid)}`);
      assert.equal(response.res.status, 200);
      assert.equal(response.res.headers.get("content-type"), "image/gif");
      assert.deepEqual(Buffer.from(response.buffer), bytes, "all animation frames survive unchanged");
    }
    assert.equal(requests.length, 1);
  });

  it("never exposes a private attachment through an emoji token or typed federation fetch", async () => {
    const attachment = await MediaService.createPendingMedia(alice.id, "message_attachment", TINY_PNG, "private.png");
    await MediaService.markMedia([attachment.id], "linked");
    await FederationMessages.contentFromWire(
      emojiToken({ name: "private", mediaGuid: attachment.guid, extension: "png" }),
    );
    const forged = await apiFetch(env.baseUrl, `/media/custom_emoji/${encodeURIComponent(attachment.guid)}`);
    assert.equal(forged.res.status, 404);
    const fetchTyped = (guid: string) => {
      const path = `/federation/v1/media/custom_emoji/${encodeURIComponent(guid)}`;
      return fetch(`${env.socketUrl}${path}`, { headers: remote.headers("GET", path, "") });
    };
    assert.equal((await fetchTyped(attachment.guid)).status, 404);
    const { media } = await localEmoji();
    assert.equal((await fetchTyped(media.guid)).status, 200);
  });

  it("rejects unsafe formats and refuses non-image bytes from an emoji's source", async () => {
    const guid = remote.guid("media");
    const token = emojiToken({ name: "party", mediaGuid: guid, extension: "gif" });
    await FederationMessages.contentFromWire(token.replace(":gif>", ":svg>"));
    assert.equal(await database.Media.count(), 0);
    serveEmoji(guid, "gif");
    await FederationMessages.contentFromWire(token);
    captureFederation(() => Buffer.from("<script>not an image</script>"));
    assert.equal((await apiFetch(env.baseUrl, `/media/custom_emoji/${encodeURIComponent(guid)}`)).res.status, 502);
  });

  it("does not let a forged token reserve a private attachment's media GUID", async () => {
    const guid = remote.guid("media");
    const token = emojiToken({ name: "private", mediaGuid: guid, extension: "png" });
    captureFederation(() => {
      throw new FederationRequestError("remote.example", 404, "not_found", "not an emoji", false);
    });
    assert.equal(await FederationMessages.contentFromWire(token), token);
    assert.equal(await database.Media.count(), 0);
    const attachment = await FederationMedia.upsertRef({
      guid,
      mediaType: "message_attachment",
      extension: "png",
      size: TINY_PNG.length,
      fileName: "private.png",
    });
    assert.equal(attachment.mediaType, "message_attachment");
    assert.equal((await apiFetch(env.baseUrl, `/media/custom_emoji/${encodeURIComponent(guid)}`)).res.status, 404);
  });

  it("keeps emoji-rich messages within the wire limit with readable labels for overflow", async () => {
    await localEmoji("aa");
    const content = ":aa:".repeat(MAX_MESSAGE_CONTENT_LENGTH / 4);
    const wire = await FederationMessages.contentToWire(content);
    assert.equal(wire.length, MAX_MESSAGE_CONTENT_LENGTH);
    assert.equal(wire, "[aa]".repeat(MAX_MESSAGE_CONTENT_LENGTH / 4));
    assert.equal(await FederationMessages.contentFromWire(content), wire);
    const mixed = `${"x".repeat(MAX_MESSAGE_CONTENT_LENGTH - 50)}:aa: <gif:gifgooder@gifs.example/a.webp:1x1>`;
    assert.ok((await FederationMessages.contentToWire(mixed)).length <= MAX_MESSAGE_CONTENT_LENGTH);
    const unicode = `${"😀".repeat(15_000)}${":aa:".repeat(1_000)}`;
    assert.ok(Buffer.byteLength(unicode) < 65535);
    const expanded = await FederationMessages.contentToWire(unicode);
    assert.ok(Buffer.byteLength(expanded) <= 65535);
    assert.ok(expanded.startsWith("😀".repeat(15_000)));
    assert.ok(expanded.includes("[aa]"));
    assert.ok(parseEmojis(expanded).length > 0);
  });

  it("bounds first-seen metadata lookups and concurrency while preserving every fallback label", async () => {
    const guids = Array.from({ length: 48 }, () => remote.guid("media"));
    const tokens = guids.map((mediaGuid, index) => emojiToken({ name: `emote_${index}`, mediaGuid, extension: "gif" }));
    const content = `before ${tokens.join(" ")} after`;
    let active = 0;
    let peak = 0;
    const { requests } = captureFederation(async (_domain, _method, path) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active--;
      return {
        media: {
          guid: decodeURIComponent(path.split("/").at(-1)!.split("?")[0]),
          mediaType: "custom_emoji",
          extension: "gif",
          fileName: null,
          size: 100,
        },
      };
    });
    assert.equal(await FederationMessages.contentFromWire(content), content);
    assert.equal(requests.length, 32);
    assert.ok(peak <= 4);
    assert.equal(await database.Media.count(), 32);
    assert.equal(
      replaceEmojiTokens(content),
      `before ${guids.map((_guid, index) => `:emote_${index}:`).join(" ")} after`,
    );
    await FederationMessages.contentFromWire(tokens.slice(0, 32).join(" "));
    assert.equal(requests.length, 32, "verified references never fetch metadata again");
    assert.equal(await database.Media.count({ where: { guid: guids.slice(32) } }), 0);
  });

  it("shares failed lookup cooldowns across messages and retries after the cooldown", async () => {
    const guid = remote.guid("media");
    const content = `hello ${emojiToken({ name: "missing", mediaGuid: guid, extension: "gif" })}`;
    const { requests } = captureFederation(() => {
      throw new FederationRequestError("remote.example", 404, "not_found", "missing", false);
    });
    for (let attempt = 0; attempt < 3; attempt++)
      assert.equal(await FederationMessages.contentFromWire(content), content);
    assert.equal(requests.length, 1);
    assert.equal(replaceEmojiTokens(content), "hello :missing:");
    assert.equal(await database.Media.count(), 0);
    await storage.federation.releaseThrottle(`emoji-metadata:${guid}`);
    const retry = serveEmoji(guid, "gif");
    await FederationMessages.contentFromWire(content);
    assert.equal(retry.requests.length, 1);
    assert.equal(await database.Media.count(), 1);
  });

  it("does not discover unknown sources or query pending or blocked peers for user-supplied tokens", async () => {
    const guid = remote.guid("media");
    const token = emojiToken({ name: "party", mediaGuid: guid, extension: "gif" });
    const unknown = token.replace("remote.example", "unknown.example");
    const { requests } = captureFederation(() => {
      throw new Error("untrusted source queried");
    });
    assert.equal(await FederationMessages.contentFromWire(unknown), unknown);
    assert.equal(await database.Instance.count({ where: { baseUrl: "unknown.example" } }), 0);
    await remote.row.update({ trust: "pending" });
    assert.equal(await FederationMessages.contentFromWire(token), token);
    await remote.row.update({ trust: "approved" });
    enableFederation({ blockedInstances: ["remote.example"] });
    assert.equal(await FederationMessages.contentFromWire(token), token);
    assert.equal(requests.length, 0);
    assert.equal(await database.Media.count(), 0);
  });
});
