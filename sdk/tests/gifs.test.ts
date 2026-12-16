import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { gifMediaUrl, gifPathFromUrl, gifToken, parseGifs, replaceGifTokens, type GifProvider } from "../src/gifs";

const PATH = "ii/c3a19a0b747a76e98651f2b9a3cca5ff/c4/80/XtfNihJm.webp";
const TOKEN = `<gif:klipy/${PATH}:356x200>`;
const GOODER_PATH = "reactions/facepalm.webp";
const GOODER_HOST = "gif.example.test";
const GOODER_TOKEN = `<gif:gifgooder@${GOODER_HOST}/${GOODER_PATH}:320x240>`;
const GOODER = { gifgooder: "https://gif.example.test" };
const GOODER_URL = "https://gif.example.test/media-files/reactions/facepalm.webp";

describe("gifs", () => {
  it("finds tokens among text and preserves source positions", () => {
    const text = `look ${TOKEN} and <gif:klipy/a/b_c-d.gif:200x200> lol`;
    const gifs = parseGifs(text);

    assert.deepEqual(
      gifs.map((gif) => [gif.provider, gif.path, gif.width, gif.height]),
      [
        ["klipy", PATH, 356, 200],
        ["klipy", "a/b_c-d.gif", 200, 200],
      ],
    );
    for (const gif of gifs) assert.equal(text.slice(gif.start, gif.end), gif.token);
  });

  it("ignores code, escapes, unknown providers and malformed tokens", () => {
    assert.deepEqual(
      parseGifs(
        "`<gif:klipy/a.gif:1x1>` ```\n<gif:klipy/a.gif:1x1>\n``` \\<gif:klipy/a.gif:1x1> <gif:giphy/a.gif:1x1> " +
          "<gif:klipy/../a.gif:1x1> <gif:klipy//a.gif:1x1> <gif:klipy/a.png:1x1> <gif:klipy/a%2f.gif:1x1> " +
          "<gif:klipy/a.gif:0x1> <gif:klipy/a.gif:1x12345> <gif:klipy/a.gif>",
      ),
      [],
    );
  });

  it("builds a token that parses back to itself", () => {
    const token = gifToken({ provider: "klipy", path: PATH, width: 355.6, height: 200 });
    assert.equal(token, TOKEN);
    assert.equal(parseGifs(token)[0].token, token);
  });

  it("refuses to build a token that could not be rendered", () => {
    assert.throws(() => gifToken({ provider: "klipy", path: "../evil.gif", width: 1, height: 1 }));
    assert.throws(() => gifToken({ provider: "klipy", path: "a.gif", width: 0, height: 1 }));
    assert.throws(() => gifToken({ provider: "giphy" as GifProvider, path: "a.gif", width: 1, height: 1 }));
    assert.throws(() => gifToken({ provider: "constructor" as GifProvider, path: "a.gif", width: 1, height: 1 }));
  });

  it("only ever points at the provider's media host", () => {
    assert.equal(gifMediaUrl({ provider: "klipy", path: PATH }), `https://static.klipy.com/${PATH}`);
    assert.equal(gifMediaUrl({ provider: "gifgooder", host: GOODER_HOST, path: GOODER_PATH }), GOODER_URL);
  });

  it("accepts only plain image urls on the media host", () => {
    assert.equal(gifPathFromUrl(`https://static.klipy.com/${PATH}`, "klipy"), PATH);
    for (const url of [
      `http://static.klipy.com/${PATH}`,
      `https://static.klipy.com.evil.test/${PATH}`,
      `https://evil.test/${PATH}`,
      `https://static.klipy.com/${PATH}?track=1`,
      `https://user@static.klipy.com/${PATH}`,
      "https://static.klipy.com/a%2F..%2Fb.gif",
      "https://static.klipy.com/a.mp4",
      "not a url",
      42,
    ]) {
      assert.equal(gifPathFromUrl(url, "klipy"), null, String(url));
    }
    // a provider's urls are only good on its own host
    assert.equal(gifPathFromUrl(`https://static.klipy.com/${PATH}`, "gifgooder"), null);
    assert.equal(gifPathFromUrl(GOODER_URL, "klipy", GOODER), null);
  });

  describe("gifgooder", () => {
    it("names the host that serves it, and loads from there over https", () => {
      const token = gifToken({ provider: "gifgooder", host: GOODER_HOST, path: GOODER_PATH, width: 320, height: 240 });
      assert.equal(token, GOODER_TOKEN);
      const [gif] = parseGifs(`look ${token} lol`);
      assert.deepEqual(
        [gif.provider, gif.host, gif.path, gif.width, gif.height],
        ["gifgooder", GOODER_HOST, GOODER_PATH, 320, 240],
      );
      assert.equal(gifMediaUrl(gif), GOODER_URL);
      assert.equal(
        gifMediaUrl(parseGifs(`<gif:gifgooder@localhost:3000/${GOODER_PATH}:1x1>`)[0]),
        `https://localhost:3000/media-files/${GOODER_PATH}`,
      );
      assert.equal(gifPathFromUrl(GOODER_URL, "gifgooder", GOODER), GOODER_PATH);
    });

    it("loads a GIF from gifgooder's default pack", () => {
      const [gif] = parseGifs(`<gif:gifgooder@${GOODER_HOST}/facepalm.webp:320x240>`);
      assert.equal(gifMediaUrl(gif), "https://gif.example.test/media-files/facepalm.webp");
    });

    it("needs a host for gifgooder, and refuses one for KLIPY", () => {
      assert.deepEqual(parseGifs(`<gif:gifgooder/${GOODER_PATH}:1x1>`), []);
      assert.deepEqual(parseGifs(`<gif:klipy@${GOODER_HOST}/${PATH}:1x1>`), []);
      assert.throws(() => gifToken({ provider: "gifgooder", path: GOODER_PATH, width: 1, height: 1 }));
      assert.throws(() => gifToken({ provider: "klipy", host: GOODER_HOST, path: PATH, width: 1, height: 1 }));
      assert.equal(gifMediaUrl({ provider: "gifgooder", path: GOODER_PATH }), null);
      assert.equal(gifMediaUrl({ provider: "klipy", host: GOODER_HOST, path: PATH }), null);
    });

    it("refuses malformed hosts and media paths", () => {
      for (const host of [
        "https://gif.example.test",
        "gif.example.test/path",
        "user@host",
        "GIF.EXAMPLE",
        "a:70000",
        "*",
      ]) {
        assert.throws(() => gifToken({ provider: "gifgooder", host, path: GOODER_PATH, width: 1, height: 1 }));
        assert.deepEqual(parseGifs(`<gif:gifgooder@${host}/${GOODER_PATH}:1x1>`), []);
        assert.equal(gifMediaUrl({ provider: "gifgooder", host, path: GOODER_PATH }), null);
      }
      assert.deepEqual(parseGifs(`<gif:gifgooder@%FF/${GOODER_PATH}:1x1>`), []);
      assert.equal(gifMediaUrl({ provider: "gifgooder", host: GOODER_HOST, path: "../other.webp" }), null);
    });

    it("takes the url its api sends, whose ?v= cache-buster the token and the url built from it leave out", () => {
      const path = gifPathFromUrl(`${GOODER_URL}?v=ac75fe29`, "gifgooder", GOODER);
      assert.equal(path, GOODER_PATH);
      assert.equal(gifMediaUrl({ provider: "gifgooder", host: GOODER_HOST, path: path! }), GOODER_URL);
    });

    it("checks api urls against the configured host", () => {
      assert.equal(gifPathFromUrl(GOODER_URL, "gifgooder"), null);
    });

    it("accepts only a media file on the instance's gifgooder host", () => {
      for (const url of [
        // the still, not the animation
        "https://gif.example.test/media-files/facepalm.thumb.webp",
        "https://gif.example.test/media-files/reactions/facepalm.thumb.webp",
        "https://gif.example.test/media-files/facepalm.webp#x",
        // a pack, and nothing deeper
        "https://gif.example.test/media-files/a/b/facepalm.webp",
        "https://gif.example.test/media-files/%2e%2e/facepalm.webp",
        "https://gif.example.test/media-files/reactions%2Ffacepalm.webp",
        "https://gif.example.test/media-files//facepalm.webp",
        "https://gif.example.test/media-files/Reactions/facepalm.webp",
        "https://gif.example.test/media-files/Face_Palm.webp",
        "https://gif.example.test/media-files/facepalm.gif",
        "https://gif.example.test/api/v1/media/facepalm.webp",
        "http://gif.example.test/media-files/facepalm.webp",
        "https://gif.example.test.evil.test/media-files/facepalm.webp",
        "https://gif.refract.chat/media-files/facepalm.webp",
        "https://user@gif.example.test/media-files/facepalm.webp",
      ]) {
        assert.equal(gifPathFromUrl(url, "gifgooder", GOODER), null, url);
      }
    });

    it("ignores tokens that are not a lowercase slug", () => {
      assert.deepEqual(
        parseGifs(
          ["facepalm.gif", "Face.webp", "a/b/facepalm.webp", "-face.webp", "Pack/face.webp", "-pack/face.webp"]
            .map((path) => `<gif:gifgooder@${GOODER_HOST}/${path}:1x1>`)
            .join(" "),
        ),
        [],
      );
      assert.throws(() =>
        gifToken({ provider: "gifgooder", host: GOODER_HOST, path: "ii/c3a19a0b/XtfNihJm.webp", width: 1, height: 1 }),
      );
    });
  });

  it("swaps tokens for a word where only text can be shown", () => {
    assert.equal(replaceGifTokens(`hi ${TOKEN} there`), "hi GIF there");
    assert.equal(replaceGifTokens(`${GOODER_TOKEN} ${TOKEN}`), "GIF GIF");
    assert.equal(replaceGifTokens(`\`${TOKEN}\``, "[GIF]"), `\`${TOKEN}\``);
  });
});
