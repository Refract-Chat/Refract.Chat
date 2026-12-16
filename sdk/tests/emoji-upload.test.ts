import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { EmojiEndpoint, EmojiImportError } from "../src/endpoints/emoji";

describe("binary emoji imports", () => {
  it("sends archive bytes with encoded metadata instead of a JSON/base64 body", async () => {
    const calls: any[] = [];
    const endpoint = new EmojiEndpoint({
      post: async (...args: any[]) => {
        calls.push(args);
        return {};
      },
    } as any);
    const file = new Blob([new Uint8Array(120_000)]);
    await endpoint.importArchiveFile(file, { filename: "Cats & dogs.zip", packName: "Cats / dogs" });
    assert.equal(calls.length, 1);
    const url = new URL(calls[0][0], "https://test.invalid");
    assert.equal(url.pathname, "/emoji/import");
    assert.equal(url.searchParams.get("kind"), "archive");
    assert.equal(url.searchParams.get("filename"), "Cats & dogs.zip");
    assert.equal(url.searchParams.get("packName"), "Cats / dogs");
    assert.deepEqual(await calls[0][1].arrayBuffer(), await file.arrayBuffer());
    assert.equal(calls[0][1].type, "application/octet-stream");
    assert.equal(calls[0][2].headers["Content-Type"], "application/octet-stream");
  });

  it("uploads loose images sequentially into one default pack and aggregates responses", async () => {
    let active = 0;
    const calls: any[] = [];
    const endpoint = new EmojiEndpoint({
      post: async (...args: any[]) => {
        assert.equal(active++, 0, "only one upload is active");
        calls.push(args);
        await Promise.resolve();
        active--;
        return {
          success: true,
          imported: calls.length === 1 ? ["first"] : [],
          skippedExisting: calls.length === 2 ? ["second"] : [],
          skippedInvalid: [],
          packName: "Imported",
          packs: [{ id: calls.length }],
        };
      },
    } as any);
    const first = new Blob(["first"]),
      second = new Blob(["second"]);
    const result = await endpoint.importImageFiles([
      { filename: "first.png", file: first },
      { filename: "second.png", file: second },
    ]);
    assert.deepEqual(result.imported, ["first"]);
    assert.deepEqual(result.skippedExisting, ["second"]);
    assert.deepEqual(result.packs, [{ id: 2 }]);
    assert.equal(result.packName, "Imported");
    assert.deepEqual(await calls[0][1].arrayBuffer(), await first.arrayBuffer());
    assert.deepEqual(await calls[1][1].arrayBuffer(), await second.arrayBuffer());
    assert.equal(calls[0][1].type, "application/octet-stream");
    assert.equal(calls[1][1].type, "application/octet-stream");
    for (const call of calls)
      assert.equal(new URL(call[0], "https://test.invalid").searchParams.get("packName"), "Imported");
  });

  it("rejects empty image selections before uploading", async () => {
    let requests = 0;
    const endpoint = new EmojiEndpoint({
      post: async () => {
        requests++;
      },
    } as any);
    await assert.rejects(endpoint.importImageFiles([]), /at least one/);
    assert.equal(requests, 0);
  });

  it("reports committed imports when a later image fails and stops subsequent requests", async () => {
    let requests = 0;
    const endpoint = new EmojiEndpoint({
      post: async () => {
        if (++requests === 2) throw { code: "rate_limited", message: "Wait a moment and try again." };
        return {
          success: true,
          imported: ["first"],
          skippedExisting: [],
          skippedInvalid: [],
          packName: "Imported",
          packs: [{ id: 1 }],
        };
      },
    } as any);
    await assert.rejects(
      endpoint.importImageFiles(
        ["first", "second", "third"].map((name) => ({ filename: `${name}.png`, file: new Blob([name]) })),
      ),
      (error: unknown) => {
        assert.ok(error instanceof EmojiImportError);
        assert.equal(error.code, "rate_limited");
        assert.match(error.message, /second.png.*Wait a moment.*2 file\(s\).*Completed imports were kept/);
        assert.deepEqual(error.partialResult.imported, ["first"]);
        assert.deepEqual(error.partialResult.packs, [{ id: 1 }]);
        assert.equal(error.remainingFiles, 2);
        return true;
      },
    );
    assert.equal(requests, 2);
  });

  it("allows instances to accept more than the default 250 images and preserves an explicitly named pack", async () => {
    let requests = 0;
    const endpoint = new EmojiEndpoint({
      post: async (url: string) => {
        requests++;
        assert.equal(new URL(url, "https://test.invalid").searchParams.get("packName"), "My pack");
        return {
          success: true,
          imported: [],
          skippedExisting: [`emoji-${requests}`],
          skippedInvalid: [],
          packName: "My pack",
          packs: [],
        };
      },
    } as any);
    const result = await endpoint.importImageFiles(
      Array.from({ length: 251 }, (_, index) => ({ filename: `emoji-${index}.png`, file: new Blob(["image"]) })),
      { packName: " My pack " },
    );
    assert.equal(requests, 251);
    assert.equal(result.skippedExisting.length, 251);
    assert.equal(result.packName, "My pack");
  });

  it("adds archives and images to an existing pack by id instead of naming one", async () => {
    const urls: URL[] = [];
    const endpoint = new EmojiEndpoint({
      post: async (url: string) => {
        urls.push(new URL(url, "https://test.invalid"));
        return { success: true, imported: [], skippedExisting: [], skippedInvalid: [], packName: "Cats", packs: [] };
      },
    } as any);
    await endpoint.importArchiveFile(new Blob(["zip"]), { filename: "more cats.zip", packId: 7 });
    await endpoint.importImageFiles(
      ["one", "two"].map((name) => ({ filename: `${name}.png`, file: new Blob([name]) })),
      { packId: 7 },
    );
    assert.equal(urls.length, 3);
    for (const url of urls) {
      assert.equal(url.searchParams.get("packId"), "7");
      assert.equal(url.searchParams.get("packName"), null);
    }
  });

  it("downloads a pack export as binary", async () => {
    const calls: any[] = [];
    const archive = new Blob(["zip"]);
    const endpoint = new EmojiEndpoint({
      get: async (...args: any[]) => {
        calls.push(args);
        return archive;
      },
    } as any);
    assert.equal(await endpoint.exportPack(7), archive);
    assert.deepEqual(calls, [["/emoji/pack/7/export", { responseType: "blob" }]]);
  });

  it("reports a first-file failure without inventing completed imports or leaking internal errors", async () => {
    let requests = 0;
    const endpoint = new EmojiEndpoint({
      post: async () => {
        requests++;
        throw new Error("internal transport configuration details");
      },
    } as any);
    await assert.rejects(
      endpoint.importImageFiles(
        ["first", "second"].map((name) => ({ filename: `${name}.png`, file: new Blob([name]) })),
      ),
      (error: unknown) => {
        assert.ok(error instanceof EmojiImportError);
        assert.equal(error.code, "internal_server_error");
        assert.equal(error.remainingFiles, 2);
        assert.deepEqual(error.partialResult.imported, []);
        assert.deepEqual(error.partialResult.packs, []);
        assert.doesNotMatch(error.message, /internal transport configuration/);
        return true;
      },
    );
    assert.equal(requests, 1);
  });
});
