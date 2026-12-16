import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activityFrame, ActivitySlotStore, type ActivitySlot } from "../../src/lib/activities.ts";

const app = "https://chat.example.org";

describe("activity frames", () => {
  it("runs a page hosted elsewhere with its own origin's rights", () => {
    assert.deepEqual(activityFrame("https://you.github.io/game/", app), {
      sandbox: "allow-scripts allow-forms allow-pointer-lock allow-popups allow-same-origin",
      origin: "https://you.github.io",
    });
  });

  it("runs a packaged activity on the app's own site without them, in an opaque origin", () => {
    const packaged = { sandbox: "allow-scripts allow-forms allow-pointer-lock allow-popups", origin: "null" };
    assert.deepEqual(activityFrame("https://chat.example.org/activities/basic/", app), packaged);
    // the desktop app is on refract://app, and names the instance it talks to instead
    assert.deepEqual(
      activityFrame("https://chat.example.org/activities/basic/", "https://chat.example.org/"),
      packaged,
    );
  });

  it("never frames anything else on the app's own site, or anything but a web page", () => {
    for (const url of [
      "https://chat.example.org/",
      "https://chat.example.org/api/v1/user/me",
      "https://chat.example.org/activities/../api/v1/user/me",
      "https://chat.example.org/activities%2F../",
      "javascript:alert(1)",
      "data:text/html,hi",
      "not a url",
    ]) {
      assert.equal(activityFrame(url, app), null, url);
    }
  });
});

describe("activity frames in a call another instance hosts", () => {
  const packaged = { sandbox: "allow-scripts allow-forms allow-pointer-lock allow-popups", origin: "null" };

  it("runs what that instance packages without its site's rights, as it serves it, and frames nothing else of its site", () => {
    assert.deepEqual(activityFrame("https://other.example/activities/basic/", app, "other.example"), packaged);
    for (const url of ["https://other.example/", "https://other.example/api/v1/user/me"]) {
      assert.equal(activityFrame(url, app, "other.example"), null, url);
    }
    // an instance running on this machine while developing is on http
    assert.deepEqual(activityFrame("http://localhost:8788/activities/basic/", app, "localhost:8788"), packaged);
  });

  it("still runs a page hosted anywhere else with its own origin's rights, and ours as ours", () => {
    assert.deepEqual(activityFrame("https://activities.other.example/watch/", app, "other.example"), {
      sandbox: "allow-scripts allow-forms allow-pointer-lock allow-popups allow-same-origin",
      origin: "https://activities.other.example",
    });
    assert.deepEqual(activityFrame("https://chat.example.org/activities/basic/", app, "other.example"), packaged);
    assert.equal(activityFrame("https://chat.example.org/", app, "other.example"), null);
  });
});

describe("where an activity's page is shown", () => {
  const slot = (sessionId: string, visible = true): ActivitySlot => ({
    sessionId,
    element: {} as HTMLElement,
    visible,
    fullscreen: { isFullscreen: false, onChange: () => {} },
  });
  it("uses the stage that offered its slot last, falling back as stages go", () => {
    const store = new ActivitySlotStore();
    const leaving = {};
    const arriving = {};
    let changes = 0;
    store.subscribe(() => changes++);
    const first = slot("session-1");
    store.offer(leaving, first);
    const second = slot("session-1");
    // a stage mounting as another unmounts: the page moves over without a gap
    store.offer(arriving, second);
    assert.equal(store.get(), second);
    store.offer(leaving, null);
    assert.equal(store.get(), second);
    store.offer(arriving, null);
    assert.equal(store.get(), null);
    assert.equal(changes, 3);
  });
  it("keeps a stage's place when it changes the slot it offered", () => {
    const store = new ActivitySlotStore();
    const older = {};
    const newer = {};
    store.offer(older, slot("session-1"));
    const latest = slot("session-1");
    store.offer(newer, latest);
    // the older stage hiding its tile does not take the page back
    store.offer(older, slot("session-1", false));
    assert.equal(store.get(), latest);
  });
  it("offers a layer over the page only while one is set", () => {
    const store = new ActivitySlotStore();
    let changes = 0;
    store.subscribe(() => changes++);
    const layer = {} as HTMLElement;
    store.setOverlay(layer);
    store.setOverlay(layer);
    assert.equal(store.overlay(), layer);
    store.setOverlay(null);
    assert.equal(store.overlay(), null);
    assert.equal(changes, 2);
  });
});
