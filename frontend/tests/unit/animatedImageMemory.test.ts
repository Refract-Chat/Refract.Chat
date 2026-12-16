import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import {
  animationFrameSize,
  clearAnimationCache,
  drawAnimationFrame,
  loadAnimationTiming,
} from "../../src/lib/animatedImage.ts";

const originalFetch = globalThis.fetch;
const originalDecoder = Object.getOwnPropertyDescriptor(globalThis, "ImageDecoder");
const gif = Buffer.from(
  "R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAGQAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQBGQAAACwAAAAAAgACAIEAgAAAAAAAAAAAAAAIBgABCAQQEAAh+QQBGQAAACwAAAAAAgACAIEAAP8AAAAAAAAAAAAIBgABCAQQEAA7",
  "base64",
);
const requests = new Map<string, number>();
let fileBytes = gif.byteLength;
let opened = 0;
let closed = 0;
let framesClosed = 0;
let maximumOpen = 0;
let deferDecode = false;
let options: ImageDecoderInit[] = [];
let pendingDecodes: Array<() => void> = [];

class Decoder {
  static async isTypeSupported() {
    return true;
  }
  constructor(init: ImageDecoderInit) {
    options.push(init);
    opened++;
    maximumOpen = Math.max(maximumOpen, opened - closed);
  }
  decode() {
    const frame = {
      image: {
        displayWidth: 2048,
        displayHeight: 2048,
        close() {
          framesClosed++;
        },
      },
    };
    return deferDecode ? new Promise((resolve) => pendingDecodes.push(() => resolve(frame))) : Promise.resolve(frame);
  }
  close() {
    closed++;
  }
}

function canvas() {
  return { width: 0, height: 0, getContext: () => ({ drawImage() {} }) } as unknown as HTMLCanvasElement;
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  clearAnimationCache();
  requests.clear();
  fileBytes = gif.byteLength;
  opened = closed = framesClosed = maximumOpen = 0;
  deferDecode = false;
  options = [];
  pendingDecodes = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.set(url, (requests.get(url) ?? 0) + 1);
    const bytes = new Uint8Array(fileBytes);
    bytes.set(gif);
    return new Response(bytes, { headers: { "content-type": "image/gif" } });
  };
  Object.defineProperty(globalThis, "ImageDecoder", { configurable: true, value: Decoder });
});

after(() => {
  clearAnimationCache();
  globalThis.fetch = originalFetch;
  if (originalDecoder) Object.defineProperty(globalThis, "ImageDecoder", originalDecoder);
  else Reflect.deleteProperty(globalThis, "ImageDecoder");
});

describe("animated image resource budgets", () => {
  it("allocates display-sized avatar frames and preserves the source aspect ratio", () => {
    assert.deepEqual(animationFrameSize(8192, 8192, 32, 32, 2), { width: 64, height: 64 });
    assert.deepEqual(animationFrameSize(8192, 4096, 32, 32, 2), { width: 128, height: 64 });
    assert.deepEqual(animationFrameSize(4, 4, 32, 32, 2), { width: 4, height: 4 });
    const fallback = animationFrameSize(8192, 8192, 0, 0, 4);
    assert.ok(fallback.width * fallback.height <= 1_048_576);
    assert.equal(fallback.width, 1024);
  });

  it("deduplicates timing reads without retaining their encoded files", async () => {
    fileBytes = 2 * 1024 * 1024;
    const timing = await Promise.all(Array.from({ length: 20 }, () => loadAnimationTiming("/timing.gif")));
    assert.ok(timing.every((value) => value?.frames.length === 3));
    assert.equal(requests.get("/timing.gif"), 1);
    // Timing metadata cannot satisfy a frame decode: only metadata was retained.
    assert.equal(await drawAnimationFrame(canvas(), "/timing.gif", 0), true);
    assert.equal(requests.get("/timing.gif"), 2);
    await loadAnimationTiming("/timing.gif");
    await drawAnimationFrame(canvas(), "/timing.gif", 1);
    assert.equal(requests.get("/timing.gif"), 2);
  });

  it("evicts encoded frame data by byte budget, well before 200 large files", async () => {
    fileBytes = 2 * 1024 * 1024;
    for (let index = 0; index < 20; index++) {
      assert.equal(await drawAnimationFrame(canvas(), `/budget-${index}.gif`, 0), true);
    }
    await drawAnimationFrame(canvas(), "/budget-19.gif", 0);
    assert.equal(requests.get("/budget-19.gif"), 1);
    await drawAnimationFrame(canvas(), "/budget-0.gif", 0);
    assert.equal(requests.get("/budget-0.gif"), 2);
    assert.equal(opened, closed);
    assert.equal(opened, framesClosed);
  });

  it("limits simultaneous decoders and skips a cancelled queued freeze", async () => {
    deferDecode = true;
    const abort = new AbortController();
    const first = drawAnimationFrame(canvas(), "/first.gif", 0);
    const second = drawAnimationFrame(canvas(), "/second.gif", 0);
    const third = drawAnimationFrame(canvas(), "/cancelled.gif", 0, undefined, abort.signal);
    while (pendingDecodes.length < 2) await turn();
    assert.equal(maximumOpen, 2);
    abort.abort();
    pendingDecodes.splice(0).forEach((finish) => finish());
    assert.deepEqual(await Promise.all([first, second, third]), [true, true, false]);
    assert.equal(requests.has("/cancelled.gif"), false);
    assert.equal(opened, closed);
  });

  it("requests a resized decoder frame and releases the decoded frame", async () => {
    const surface = canvas();
    assert.equal(await drawAnimationFrame(surface, "/resized.gif", 0, { width: 64, height: 64 }), true);
    assert.equal(options[0].desiredWidth, 64);
    assert.equal(options[0].desiredHeight, 64);
    assert.equal(surface.width, 64);
    assert.equal(surface.height, 64);
    assert.equal(framesClosed, 1);
    assert.equal(closed, 1);
  });

  it("cancels oversized reads before retaining an encoded file", async () => {
    let cancelled = 0;
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled++;
          },
        }),
        {
          headers: { "content-type": "image/gif", "content-length": String(17 * 1024 * 1024) },
        },
      );
    assert.equal(await loadAnimationTiming("/oversized.gif"), null);
    assert.equal(cancelled, 1);
    assert.equal(opened, 0);
  });

  it("clears account-owned bytes and metadata together", async () => {
    await drawAnimationFrame(canvas(), "/account.gif", 0);
    await loadAnimationTiming("/account.gif");
    clearAnimationCache();
    await loadAnimationTiming("/account.gif");
    assert.equal(requests.get("/account.gif"), 2);
  });
});
