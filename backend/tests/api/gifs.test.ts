import { describe, it, before, beforeEach, after, afterEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";

import { parseGifs } from "@refract-chat/sdk";

import { createTestServer, createTestUser, apiFetch } from "../helpers";
import storage from "../../src/redis/redis";
import ConfigLibrary from "../../src/lib/config";
import GifService, { GifProviderError } from "../../src/services/gif";

const TEST_KEY = "test-klipy-key-do-not-leak";
const TEST_TOKEN = "test-gifgooder-token-do-not-leak";
const GOODER = "https://gif.example.test";
const MEDIA = "https://static.klipy.com/ii/c3a19a0b747a76e98651f2b9a3cca5ff/c4/80";
const GOODER_MEDIA = `${GOODER}/media-files`;

/** Stand in for the instance's GIF settings, as buzz-urgent does for buzz. */
function stubGifConfig(gifs: {
  enabled: boolean;
  apiKey?: string | null;
  gifgooderOrigin?: string | null;
  gifgooderToken?: string | null;
  contentFilter?: string;
}) {
  const original = ConfigLibrary.getGifConfig;
  (ConfigLibrary as any).getGifConfig = () => ({
    contentFilter: "medium",
    apiKey: null,
    gifgooderOrigin: null,
    gifgooderToken: null,
    ...gifs,
  });
  return () => {
    (ConfigLibrary as any).getGifConfig = original;
  };
}

const media = (name: string, width: number, height: number) => ({
  url: `${MEDIA}/${name}`,
  width,
  height,
  size: 1000,
});

function klipyGif(slug: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    slug,
    title: ` ${slug} GIF `,
    type: "gif",
    file: {
      hd: { gif: media(`${slug}-hd.gif`, 640, 360), webp: media(`${slug}-hd.webp`, 640, 360) },
      md: { gif: media(`${slug}-md.gif`, 356, 200), webp: media(`${slug}-md.webp`, 356, 200) },
      sm: { gif: media(`${slug}-sm.gif`, 220, 124), webp: media(`${slug}-sm.webp`, 220, 124) },
      xs: { gif: media(`${slug}-xs.gif`, 90, 50) },
    },
    ...overrides,
  };
}

const page = (items: unknown[], hasNext = false) => ({
  result: true,
  data: { data: items, current_page: 1, per_page: items.length, has_next: hasNext },
});

function gifgooderItem(name: string, overrides: Record<string, unknown> = {}) {
  return {
    guid: `guid-${name}`,
    name,
    description: ` ${name} gif `,
    terms: [],
    // its urls end in a ?v= cache-buster, which a message has no use for
    media: {
      url: `${GOODER_MEDIA}/reactions/${name}.webp?v=ac75fe29`,
      width: 320,
      height: 240,
      frames: 8,
      format: "webp",
    },
    thumb: { url: `${GOODER_MEDIA}/reactions/${name}.thumb.webp?v=ac75fe29`, width: 200, height: 150 },
    ...overrides,
  };
}

const gifgooderPage = (items: unknown[], next: string | null = null) => ({
  query: "",
  results: items,
  total: items.length,
  next,
});

/**
 * Intercept requests to a provider, and only those: the test's own calls to
 * the app go through fetch too.
 */
function stubHost(hostname: string, respond: (url: URL) => Response | Promise<Response>) {
  const realFetch = globalThis.fetch;
  const calls: URL[] = [];
  const headers: Headers[] = [];

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname !== hostname) return realFetch(input, init);
    calls.push(url);
    headers.push(new Headers(init?.headers));
    return respond(url);
  }) as typeof fetch;

  return {
    calls,
    headers,
    restore() {
      globalThis.fetch = realFetch;
    },
  };
}

const stubKlipy = (respond: (url: URL) => Response | Promise<Response>) => stubHost("api.klipy.com", respond);
const stubGifgooder = (respond: (url: URL) => Response | Promise<Response>) => stubHost("gif.example.test", respond);

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function clearGifCache() {
  const keys = await storage.client.keys("gif_cache:*");
  if (keys.length) await storage.client.del(keys);
}

let httpServer: http.Server;
let baseUrl: string;
let user: { id: number; guid: string; token: string };
let restoreConfig: (() => void) | null = null;
let klipy: ReturnType<typeof stubKlipy> | null = null;
let gifgooder: ReturnType<typeof stubGifgooder> | null = null;

describe("gif search", () => {
  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });

  // the root hooks rebuild the database before every test
  beforeEach(async () => {
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    user = await createTestUser(`gif-user-${stamp}@test.com`);
    await clearGifCache();
  });

  afterEach(() => {
    restoreConfig?.();
    restoreConfig = null;
    klipy?.restore();
    klipy = null;
    gifgooder?.restore();
    gifgooder = null;
  });

  after(async () => {
    await clearGifCache();
    httpServer.close();
  });

  it("is reported as off, and refused, on an instance without a key", async () => {
    restoreConfig = stubGifConfig({ enabled: false, apiKey: null });

    const { res: instanceResponse, json: instance } = await apiFetch(baseUrl, "/instance");
    assert.equal(instanceResponse.status, 200);
    assert.deepEqual(instance.instanceDetails.gifs, {
      enabled: false,
      provider: null,
      providers: [],
      origins: {},
    });

    const { res, json } = await apiFetch(baseUrl, "/gifs/search?q=cat", { token: user.token });
    assert.equal(res.status, 404);
    assert.equal(json.error.code, "gifs_disabled");
  });

  it("requires a signed in user", async () => {
    restoreConfig = stubGifConfig({ enabled: true, apiKey: TEST_KEY });
    const { res } = await apiFetch(baseUrl, "/gifs/search?q=cat");
    assert.equal(res.status, 401);
  });

  it("returns tokens a message can carry, without the api key", async () => {
    restoreConfig = stubGifConfig({ enabled: true, apiKey: TEST_KEY, contentFilter: "high" });
    klipy = stubKlipy(() => jsonResponse(page([klipyGif("happy-cat"), klipyGif("sad-cat")], true)));

    const { res, json } = await apiFetch(baseUrl, "/gifs/search?q=%20Happy%20%20Cat%20", { token: user.token });

    assert.equal(res.status, 200);
    assert.equal(json.results.length, 2);
    assert.equal(json.nextPage, 2);

    const [first] = json.results;
    assert.equal(first.id, "happy-cat");
    // the medium webp is what a message shows
    assert.equal(first.token, "<gif:klipy/ii/c3a19a0b747a76e98651f2b9a3cca5ff/c4/80/happy-cat-md.webp:356x200>");
    assert.equal(parseGifs(first.token).length, 1);
    assert.equal(first.title, "happy-cat GIF");
    assert.equal(first.previewUrl, `${MEDIA}/happy-cat-sm.webp`);
    assert.deepEqual([first.previewWidth, first.previewHeight], [220, 124]);
    assert.ok(!JSON.stringify(json).includes(TEST_KEY));

    const [call] = klipy.calls;
    assert.equal(call.pathname, `/api/v1/${TEST_KEY}/gifs/search`);
    assert.equal(call.searchParams.get("q"), "happy cat");
    assert.equal(call.searchParams.get("page"), "1");
    assert.equal(call.searchParams.get("content_filter"), "high");
  });

  it("serves a repeated search from the cache", async () => {
    restoreConfig = stubGifConfig({ enabled: true, apiKey: TEST_KEY });
    klipy = stubKlipy(() => jsonResponse(page([klipyGif("dog")])));

    await apiFetch(baseUrl, "/gifs/search?q=dog", { token: user.token });
    const { json } = await apiFetch(baseUrl, "/gifs/search?q=DOG", { token: user.token });

    assert.equal(klipy.calls.length, 1);
    assert.equal(json.results[0].id, "dog");
    // the last page reports no next one
    assert.equal(json.nextPage, null);
  });

  it("falls back to other renditions, and drops what cannot be shown safely", async () => {
    restoreConfig = stubGifConfig({ enabled: true, apiKey: TEST_KEY });
    klipy = stubKlipy(() =>
      jsonResponse(
        page([
          // no medium rendition, and only gifs: the small gif stands in
          klipyGif("gifonly", { file: { sm: { gif: media("gifonly-sm.gif", 220, 124) } } }),
          klipyGif("sponsored", { type: "ad" }),
          klipyGif("offhost", {
            file: {
              md: { webp: { url: "https://tracker.example.com/x.webp", width: 356, height: 200 } },
              sm: { webp: { url: "https://tracker.example.com/y.webp", width: 220, height: 124 } },
            },
          }),
          klipyGif("tracked", {
            file: { md: { webp: { url: `${MEDIA}/t.webp?uid=1`, width: 356, height: 200 } } },
          }),
          klipyGif("nosize", { file: { md: { webp: { url: `${MEDIA}/n.webp` } } } }),
          klipyGif("", {}),
        ]),
      ),
    );

    const { json } = await apiFetch(baseUrl, "/gifs/search?q=mixed", { token: user.token });
    assert.deepEqual(
      json.results.map((gif: { id: string }) => gif.id),
      ["gifonly"],
    );
    assert.equal(json.results[0].token, `<gif:klipy/ii/c3a19a0b747a76e98651f2b9a3cca5ff/c4/80/gifonly-sm.gif:220x124>`);
  });

  it("serves trending when nothing has been typed", async () => {
    restoreConfig = stubGifConfig({ enabled: true, apiKey: TEST_KEY });
    klipy = stubKlipy(() => jsonResponse(page([klipyGif("trend1")], true)));

    const { res, json } = await apiFetch(baseUrl, "/gifs/trending?page=3&limit=8", { token: user.token });

    assert.equal(res.status, 200);
    assert.equal(json.results[0].id, "trend1");
    assert.equal(json.nextPage, 4);
    assert.equal(klipy.calls[0].pathname, `/api/v1/${TEST_KEY}/gifs/trending`);
    assert.equal(klipy.calls[0].searchParams.get("page"), "3");
    assert.equal(klipy.calls[0].searchParams.get("per_page"), "8");
  });

  it("rejects an empty query and out of range paging with a reason", async () => {
    restoreConfig = stubGifConfig({ enabled: true, apiKey: TEST_KEY });
    klipy = stubKlipy(() => jsonResponse(page([])));

    const empty = await apiFetch(baseUrl, "/gifs/search?q=%20%20", { token: user.token });
    assert.equal(empty.res.status, 400);
    assert.equal(empty.json.error.code, "search_query_required");

    for (const query of ["page=0", "page=101", "page=1.5", "limit=7", "limit=51"]) {
      const { res, json } = await apiFetch(baseUrl, `/gifs/search?q=cat&${query}`, { token: user.token });
      assert.equal(res.status, 400, query);
      assert.match(json.error.message, /page must be/);
    }

    assert.equal(klipy.calls.length, 0);
  });

  it("reports the provider being down as its own error, without caching it", async () => {
    restoreConfig = stubGifConfig({ enabled: true, apiKey: TEST_KEY });
    // a wrong key comes back as a 404 with result: false
    klipy = stubKlipy(() => jsonResponse({ result: false, errors: { message: ["Invalid app key"] } }, 404));

    const first = await apiFetch(baseUrl, "/gifs/search?q=broken", { token: user.token });
    assert.equal(first.res.status, 502);
    assert.equal(first.json.error.code, "gif_provider_unavailable");
    assert.ok(!JSON.stringify(first.json).includes(TEST_KEY));

    await apiFetch(baseUrl, "/gifs/search?q=broken", { token: user.token });
    assert.equal(klipy.calls.length, 2);
  });

  describe("providers", () => {
    it("reports every provider that is set up, gifgooder first, and where gifgooder's GIFs are", async () => {
      const gifsFor = async (config: Parameters<typeof stubGifConfig>[0]) => {
        restoreConfig?.();
        restoreConfig = stubGifConfig(config);
        return (await apiFetch(baseUrl, "/instance")).json.instanceDetails.gifs;
      };
      const both = { gifgooderOrigin: GOODER, gifgooderToken: TEST_TOKEN };

      assert.deepEqual(await gifsFor({ enabled: true, apiKey: TEST_KEY, ...both }), {
        enabled: true,
        provider: "gifgooder",
        providers: ["gifgooder", "klipy"],
        origins: { gifgooder: GOODER },
      });
      assert.deepEqual(await gifsFor({ enabled: true, ...both }), {
        enabled: true,
        provider: "gifgooder",
        providers: ["gifgooder"],
        origins: { gifgooder: GOODER },
      });
      assert.deepEqual(await gifsFor({ enabled: true, apiKey: TEST_KEY }), {
        enabled: true,
        provider: "klipy",
        providers: ["klipy"],
        origins: {},
      });
      // a token with no url is not offered, but a url with no token still says where its GIFs are
      assert.deepEqual(await gifsFor({ enabled: true, apiKey: TEST_KEY, gifgooderToken: TEST_TOKEN }), {
        enabled: true,
        provider: "klipy",
        providers: ["klipy"],
        origins: {},
      });
      assert.deepEqual(await gifsFor({ enabled: true, apiKey: TEST_KEY, gifgooderOrigin: GOODER }), {
        enabled: true,
        provider: "klipy",
        providers: ["klipy"],
        origins: { gifgooder: GOODER },
      });
      // switched off, nothing is offered even with everything set up
      assert.deepEqual(await gifsFor({ enabled: false, apiKey: TEST_KEY, ...both }), {
        enabled: false,
        provider: null,
        providers: [],
        origins: { gifgooder: GOODER },
      });
    });

    it("searches the first provider unless one is asked for", async () => {
      restoreConfig = stubGifConfig({
        enabled: true,
        apiKey: TEST_KEY,
        gifgooderOrigin: GOODER,
        gifgooderToken: TEST_TOKEN,
      });
      klipy = stubKlipy(() => jsonResponse(page([klipyGif("from-klipy")])));
      gifgooder = stubGifgooder(() => jsonResponse(gifgooderPage([gifgooderItem("from-gifgooder")])));

      const first = await apiFetch(baseUrl, "/gifs/search?q=cat", { token: user.token });
      assert.equal(first.json.results[0].provider, "gifgooder");
      assert.equal(klipy.calls.length, 0);

      const second = await apiFetch(baseUrl, "/gifs/search?q=cat&provider=klipy", { token: user.token });
      assert.equal(second.json.results[0].provider, "klipy");
      assert.equal(gifgooder.calls.length, 1);
    });

    it("keeps each provider's cached answers to itself", async () => {
      restoreConfig = stubGifConfig({
        enabled: true,
        apiKey: TEST_KEY,
        gifgooderOrigin: GOODER,
        gifgooderToken: TEST_TOKEN,
      });
      klipy = stubKlipy(() => jsonResponse(page([klipyGif("dog-k")])));
      gifgooder = stubGifgooder(() => jsonResponse(gifgooderPage([gifgooderItem("dog-g")])));

      for (let round = 0; round < 2; round++) {
        const k = await apiFetch(baseUrl, "/gifs/search?q=dog&provider=klipy", { token: user.token });
        const g = await apiFetch(baseUrl, "/gifs/search?q=dog&provider=gifgooder", { token: user.token });
        assert.equal(k.json.results[0].id, "dog-k");
        assert.equal(g.json.results[0].id, "guid-dog-g");
      }

      assert.equal(klipy.calls.length, 1);
      assert.equal(gifgooder.calls.length, 1);
    });

    it("refuses a provider the instance does not offer, and one that does not exist", async () => {
      restoreConfig = stubGifConfig({ enabled: true, apiKey: TEST_KEY });
      gifgooder = stubGifgooder(() => jsonResponse(gifgooderPage([])));

      const notOffered = await apiFetch(baseUrl, "/gifs/search?q=cat&provider=gifgooder", { token: user.token });
      assert.equal(notOffered.res.status, 404);
      assert.equal(notOffered.json.error.code, "gifs_disabled");

      const trending = await apiFetch(baseUrl, "/gifs/trending?provider=gifgooder", { token: user.token });
      assert.equal(trending.res.status, 404);

      const unknown = await apiFetch(baseUrl, "/gifs/search?q=cat&provider=giphy", { token: user.token });
      assert.equal(unknown.res.status, 400);
      assert.equal(unknown.json.error.code, "invalid_parameters");
      assert.match(unknown.json.error.message, /provider must be/);

      assert.equal(gifgooder.calls.length, 0);
    });
  });

  describe("gifgooder", () => {
    it("returns tokens a message can carry, asking with the bearer token and an offset", async () => {
      restoreConfig = stubGifConfig({ enabled: true, gifgooderOrigin: GOODER, gifgooderToken: TEST_TOKEN });
      gifgooder = stubGifgooder(() =>
        jsonResponse(gifgooderPage([gifgooderItem("facepalm"), gifgooderItem("shrug")], "8")),
      );

      const { res, json } = await apiFetch(baseUrl, "/gifs/search?q=%20Face%20%20Palm%20&page=2&limit=8", {
        token: user.token,
      });

      assert.equal(res.status, 200);
      assert.equal(json.nextPage, 3);
      assert.equal(json.results.length, 2);

      const [first] = json.results;
      assert.equal(first.provider, "gifgooder");
      assert.equal(first.id, "guid-facepalm");
      assert.equal(first.title, "facepalm gif");
      assert.equal(first.token, "<gif:gifgooder@gif.example.test/reactions/facepalm.webp:320x240>");
      assert.equal(parseGifs(first.token).length, 1);
      // the animation itself previews, at the size it is sent
      assert.equal(first.previewUrl, `${GOODER_MEDIA}/reactions/facepalm.webp`);
      assert.deepEqual([first.width, first.height, first.previewWidth, first.previewHeight], [320, 240, 320, 240]);
      assert.ok(!JSON.stringify(json).includes(TEST_TOKEN));

      const [call] = gifgooder.calls;
      assert.equal(call.origin, GOODER);
      assert.equal(call.pathname, "/api/v1/search");
      assert.equal(call.searchParams.get("q"), "face palm");
      assert.equal(call.searchParams.get("limit"), "8");
      assert.equal(call.searchParams.get("pos"), "8");
      assert.equal(gifgooder.headers[0].get("authorization"), `Bearer ${TEST_TOKEN}`);
      // the token is never put in the url
      assert.ok(!call.href.includes(TEST_TOKEN));
    });

    it("lists the newest for trending, and reports the last page", async () => {
      restoreConfig = stubGifConfig({ enabled: true, gifgooderOrigin: GOODER, gifgooderToken: TEST_TOKEN });
      gifgooder = stubGifgooder(() => jsonResponse(gifgooderPage([gifgooderItem("newest")])));

      const { res, json } = await apiFetch(baseUrl, "/gifs/trending", { token: user.token });

      assert.equal(res.status, 200);
      assert.equal(json.results[0].id, "guid-newest");
      assert.equal(json.nextPage, null);
      assert.equal(gifgooder.calls[0].searchParams.get("q"), "");
      assert.equal(gifgooder.calls[0].searchParams.get("pos"), "0");
    });

    it("drops what cannot be shown safely", async () => {
      restoreConfig = stubGifConfig({ enabled: true, gifgooderOrigin: GOODER, gifgooderToken: TEST_TOKEN });
      gifgooder = stubGifgooder(() =>
        jsonResponse(
          gifgooderPage([
            gifgooderItem("fine"),
            gifgooderItem("noguid", { guid: undefined }),
            gifgooderItem("offhost", {
              media: { url: "https://tracker.example.com/offhost.webp", width: 320, height: 240 },
            }),
            // the still, not the animation
            gifgooderItem("still", {
              media: { url: `${GOODER_MEDIA}/reactions/still.thumb.webp`, width: 200, height: 150 },
            }),
            gifgooderItem("nosize", { media: { url: `${GOODER_MEDIA}/reactions/nosize.webp` } }),
            // a pack is one segment, never a path
            gifgooderItem("deep", {
              media: { url: `${GOODER_MEDIA}/a/reactions/deep.webp`, width: 320, height: 240 },
            }),
          ]),
        ),
      );

      const { json } = await apiFetch(baseUrl, "/gifs/search?q=mixed&provider=gifgooder", { token: user.token });
      assert.deepEqual(
        json.results.map((gif: { id: string }) => gif.id),
        ["guid-fine"],
      );
    });

    it("says in the log what gifgooder answered, without the token", async () => {
      const config = { enabled: true, gifgooderOrigin: GOODER, gifgooderToken: TEST_TOKEN } as any;

      gifgooder = stubGifgooder(() =>
        jsonResponse({ error: { code: "unauthorized", message: `Bad token ${TEST_TOKEN}` } }, 401),
      );
      await assert.rejects(GifService.search("gifgooder", "cat", 1, 24, config), (error: Error) => {
        assert.ok(error instanceof GifProviderError);
        assert.match(error.message, /answered 401/);
        assert.match(error.message, /unauthorized/);
        assert.ok(error.message.includes(`${GOODER}/api/v1/search`));
        assert.ok(!error.message.includes(TEST_TOKEN));
        // what the member searched for is not logged
        assert.ok(!error.message.includes("cat"));
        return true;
      });
      gifgooder.restore();

      gifgooder = stubGifgooder(() => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      });
      await assert.rejects(GifService.search("gifgooder", "dog", 1, 24, config), /fetch failed \(ECONNREFUSED\)/);
      gifgooder.restore();

      // a 200 whose answer is not a list of results
      gifgooder = stubGifgooder(() => jsonResponse({ items: [] }));
      await assert.rejects(
        GifService.search("gifgooder", "bird", 1, 24, config),
        /without a results list: \{"items":\[\]\}/,
      );
    });

    it("reports a refused token as the provider being down, without leaking it or caching it", async () => {
      restoreConfig = stubGifConfig({ enabled: true, gifgooderOrigin: GOODER, gifgooderToken: TEST_TOKEN });
      gifgooder = stubGifgooder(() =>
        jsonResponse({ error: { code: "unauthorized", message: "Missing or invalid token" } }, 401),
      );

      const first = await apiFetch(baseUrl, "/gifs/search?q=broken", { token: user.token });
      assert.equal(first.res.status, 502);
      assert.equal(first.json.error.code, "gif_provider_unavailable");
      assert.ok(!JSON.stringify(first.json).includes(TEST_TOKEN));

      await apiFetch(baseUrl, "/gifs/search?q=broken", { token: user.token });
      assert.equal(gifgooder.calls.length, 2);
    });
  });
});
