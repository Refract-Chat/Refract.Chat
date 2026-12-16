import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
// the page side of the activity API, as every instance serves it
import {
  connectToRefract,
  MAX_MESSAGE_BYTES,
  refreshIfStale,
} from "../../../backend/public/activities/refract-activity.js";

const PROTOCOL = "refract-activity/1";

/** a framed page's parent window and its own, as far as the client uses them */
function frame() {
  const posted: any[] = [];
  const host = { postMessage: (message: unknown) => posted.push(message) };
  const page = new EventEmitter() as EventEmitter & {
    addEventListener: (type: string, listener: (event: unknown) => void) => void;
    removeEventListener: (type: string, listener: (event: unknown) => void) => void;
  };
  page.addEventListener = (type, listener) => page.on(type, listener);
  page.removeEventListener = (type, listener) => page.off(type, listener);
  const fromHost = (message: object, source: unknown = host) =>
    page.emit("message", { data: { protocol: PROTOCOL, ...message }, source });
  return { posted, client: connectToRefract({ host, source: page }), page, fromHost };
}

const [ana, ben, cat] = [1, 2, 3].map((id) => ({ id, name: `User ${id}`, avatarUrl: null }));

describe("the activity client", () => {
  it("asks for its session, then hears who is in it and what they send, only from Refract", async () => {
    const { posted, client, fromHost } = frame();
    assert.deepEqual(posted, [{ protocol: PROTOCOL, type: "ready" }]);
    const heard: unknown[] = [];
    client.onMessage((from: number, data: unknown) => heard.push([from, data]));

    fromHost({ type: "init", sessionId: "s", channelId: 7, self: ana, participants: [ana], theme: "dark" });
    assert.equal((await client.ready).sessionId, "s");
    fromHost({ type: "message", from: 9, data: "spoofed" }, {});
    fromHost({ type: "message", from: 2, data: { type: "move" } });
    assert.deepEqual(heard, [[2, { type: "move" }]]);

    client.close();
    assert.deepEqual(posted.at(-1), { protocol: PROTOCOL, type: "close" });
    client.disconnect();
    fromHost({ type: "message", from: 2, data: "after" });
    assert.equal(heard.length, 1);
  });

  it("keeps who is in it, who joined and left, and who leads", async () => {
    const { client, fromHost } = frame();
    assert.equal(client.self, null);
    assert.equal(client.leader, null);
    const changes: unknown[] = [];
    client.onParticipants((_: unknown, change: { joined: (typeof ana)[]; left: (typeof ana)[] }) =>
      changes.push([change.joined.map((person) => person.id), change.left.map((person) => person.id)]),
    );
    fromHost({ type: "init", sessionId: "s", channelId: 7, self: ana, participants: [ana, ben], theme: "dark" });
    await client.ready;
    assert.deepEqual([client.self, client.leader], [ana, ana]);
    // the leader leaves: whoever has been in it longest after them takes over
    fromHost({ type: "participants", participants: [ben, cat] });
    assert.deepEqual(client.participants, [ben, cat]);
    assert.equal(client.leader, ben);
    assert.deepEqual(changes, [
      [[1, 2], []],
      [[3], [1]],
    ]);
  });

  it("settles each broadcast with Refract's answer to it, and refuses what cannot be sent", async () => {
    const { posted, client, fromHost } = frame();
    const sent = client.broadcast({ type: "move" }, [2]);
    const refused = client.broadcast({ type: "move" });
    assert.deepEqual(posted.slice(1), [
      { protocol: PROTOCOL, type: "broadcast", data: { type: "move" }, to: [2], id: 1 },
      { protocol: PROTOCOL, type: "broadcast", data: { type: "move" }, id: 2 },
    ]);
    // answered out of order, each by its own id
    fromHost({ type: "result", id: 2, error: "The activity is sending too fast." });
    fromHost({ type: "result", id: 1 });
    await sent;
    await assert.rejects(refused, /too fast/);

    await assert.rejects(client.broadcast("x".repeat(MAX_MESSAGE_BYTES)), /at most/);
    await assert.rejects(
      client.broadcast(() => undefined),
      /JSON/,
    );
    assert.equal(posted.length, 3);
  });

  it("asks Refract for full screen, and hears from Refract alone when it is", () => {
    const { posted, client, fromHost } = frame();
    const heard: boolean[] = [];
    client.onFullscreen((on: boolean) => heard.push(on));
    client.setFullscreen(true);
    assert.deepEqual(posted.at(-1), { protocol: PROTOCOL, type: "fullscreen", on: true });
    // asking is not having: only Refract's answer changes it
    assert.equal(client.fullscreen, false);
    fromHost({ type: "fullscreen", on: true }, {});
    assert.equal(client.fullscreen, false);
    fromHost({ type: "fullscreen", on: true });
    assert.equal(client.fullscreen, true);
    // the person left it with Esc
    fromHost({ type: "fullscreen", on: false });
    assert.equal(client.fullscreen, false);
    assert.deepEqual(heard, [true, false]);
  });

  it("passes back the push to talk key Refract names, and no other", () => {
    const { posted, client, page, fromHost } = frame();
    const talk = () => posted.filter((message) => message.type === "pushToTalk").map((message) => message.pressed);
    const key = (type: string, code: string, extra: object = {}) => page.emit(type, { type, code, ...extra });

    // nothing is passed back until Refract says push to talk is on
    key("keydown", "KeyV");
    assert.deepEqual(talk(), []);

    fromHost({ type: "pushToTalk", binding: { kind: "key", code: "KeyV", ignoreInText: true } });
    key("keydown", "KeyB");
    key("keydown", "KeyV");
    key("keydown", "KeyV", { repeat: true });
    key("keyup", "KeyV");
    assert.deepEqual(talk(), [true, false]);

    // a key that types does nothing while typing in the page's text box
    key("keydown", "KeyV", { target: { tagName: "INPUT", type: "text" } });
    key("keydown", "KeyV", { target: { tagName: "INPUT", type: "checkbox" } });
    assert.deepEqual(talk(), [true, false, true]);
    // losing focus lets go, since the release would be missed
    page.emit("blur", { type: "blur" });
    assert.deepEqual(talk(), [true, false, true, false]);

    // a mouse button, kept from navigating; a new binding lets go of the old
    fromHost({ type: "pushToTalk", binding: { kind: "mouse", button: 3 } });
    let prevented = 0;
    page.emit("mousedown", { type: "mousedown", button: 3, preventDefault: () => prevented++ });
    page.emit("mousedown", { type: "mousedown", button: 0 });
    fromHost({ type: "pushToTalk", binding: null });
    page.emit("mouseup", { type: "mouseup", button: 3 });
    assert.deepEqual(talk().slice(4), [true, false]);
    assert.equal(prevented, 1);

    // from anyone else, a binding is ignored
    fromHost({ type: "pushToTalk", binding: { kind: "key", code: "KeyV", ignoreInText: false } }, {});
    key("keydown", "KeyV");
    client.disconnect();
    assert.equal(talk().length, 6);
  });
});

/**
 * A page's window as the refresh check uses it: its address, the files it
 * loaded, the versions the cache holds and the server has now, by url.
 */
function refreshedPage(
  href: string,
  versions: Record<string, { cached: string | null; current: string | null; header?: string }>,
  storage: Map<string, string> | null = new Map(),
) {
  const fetched: string[] = [];
  let reloads = 0;
  const page = {
    location: {
      href,
      origin: new URL(href).origin,
      reload: () => reloads++,
    },
    sessionStorage: storage
      ? {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
        }
      : {
          getItem: () => {
            throw new Error("SecurityError");
          },
          setItem: () => {},
        },
    performance: {
      getEntriesByType: () => Object.keys(versions).map((name) => ({ name })),
    },
    fetch: async (url: string, { cache }: { cache: string }) => {
      fetched.push(`${cache} ${url}`);
      const known = versions[url];
      const value = cache === "force-cache" ? known?.cached : known?.current;
      return { headers: new Map(value ? [[known?.header ?? "etag", value]] : []) };
    },
  };
  return { page, fetched, reloads: () => reloads };
}

describe("after an admin refreshes an activity", () => {
  const app = "https://me.github.io/chess/app.js";
  const style = "https://me.github.io/chess/style.css";

  it("checks the files the page loaded from its own site, and loads it again once if one changed", async () => {
    const storage = new Map<string, string>();
    const { page, fetched, reloads } = refreshedPage(
      "https://me.github.io/chess/?refract-refresh=2",
      {
        [app]: { cached: '"v1"', current: '"v2"' },
        [style]: { cached: "Tue, 1 Sep", current: "Tue, 1 Sep", header: "last-modified" },
        "https://cdn.example.net/lib.js": { cached: '"a"', current: '"b"' },
      },
      storage,
    );
    assert.equal(await refreshIfStale(page), true);
    assert.equal(reloads(), 1);
    // another site's files are not this activity's to check
    assert.deepEqual(fetched.sort(), [
      `force-cache ${app}`,
      `force-cache ${style}`,
      `no-cache ${app}`,
      `no-cache ${style}`,
    ]);
    // loaded again, the same refresh is not checked twice
    assert.equal(await refreshIfStale(page), false);
    assert.equal(reloads(), 1);
  });

  it("leaves a page that is up to date, or was never refreshed, alone", async () => {
    const current = refreshedPage("https://me.github.io/chess/?refract-refresh=1", {
      [app]: { cached: '"v2"', current: '"v2"' },
      // nothing to tell versions apart by
      [style]: { cached: null, current: null },
    });
    assert.equal(await refreshIfStale(current.page), false);
    assert.equal(current.reloads(), 0);

    const never = refreshedPage("https://me.github.io/chess/", { [app]: { cached: '"v1"', current: '"v2"' } });
    assert.equal(await refreshIfStale(never.page), false);
    assert.deepEqual(never.fetched, []);
  });

  it("does nothing without storage to remember the check in", async () => {
    const blocked = refreshedPage(
      "https://me.github.io/chess/?refract-refresh=1",
      { [app]: { cached: '"v1"', current: '"v2"' } },
      null,
    );
    assert.equal(await refreshIfStale(blocked.page), false);
    assert.deepEqual(blocked.fetched, []);
  });
});
