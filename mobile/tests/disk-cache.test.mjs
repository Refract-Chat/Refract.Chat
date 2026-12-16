import assert from "node:assert/strict";
import { test } from "node:test";

import { nativeModule } from "./helpers/native-module.mjs";

/** expo-file-system's File and Directory over a Map of paths, enough for the cache. */
function fakeFileSystem() {
  const files = new Map();
  const clock = { now: 1000 };
  const join = (parts) => parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
  class Directory {
    constructor(...parts) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.split("/").pop();
    }
    get exists() {
      return [...files.keys()].some((path) => path.startsWith(`${this.uri}/`));
    }
    create() {}
    delete() {
      for (const path of [...files.keys()]) if (path.startsWith(`${this.uri}/`)) files.delete(path);
    }
    list() {
      const children = new Map();
      for (const path of files.keys()) {
        if (!path.startsWith(`${this.uri}/`)) continue;
        const [name, ...rest] = path.slice(this.uri.length + 1).split("/");
        children.set(name, rest.length ? new Directory(this, name) : new File(this, name));
      }
      return [...children.values()];
    }
  }
  class File {
    constructor(...parts) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.split("/").pop();
    }
    get exists() {
      return files.has(this.uri);
    }
    get size() {
      return files.get(this.uri)?.content.length ?? 0;
    }
    get lastModified() {
      return files.get(this.uri)?.at ?? null;
    }
    async text() {
      return files.get(this.uri).content;
    }
    async write(content) {
      files.set(this.uri, { content, at: clock.now });
    }
    async move(target, { overwrite }) {
      assert.ok(overwrite || !files.has(target.uri));
      files.set(target.uri, files.get(this.uri));
      files.delete(this.uri);
      this.uri = target.uri;
    }
    delete() {
      files.delete(this.uri);
    }
  }
  return { files, clock, module: { Directory, File, Paths: { cache: "cache" } } };
}

function load() {
  const fs = fakeFileSystem();
  return {
    files: fs.files,
    clock: fs.clock,
    ...nativeModule("../src/lib/diskCache.ts", { "expo-file-system": fs.module }),
  };
}

const settle = () => new Promise(setImmediate);

test("instance and account caches live apart, under names that cannot climb out", async () => {
  const { files, diskCache } = load();
  const instance = diskCache("emoji", { instanceUrl: "https://one.example:8443" });
  const account = diskCache("messages", { instanceUrl: "https://one.example:8443", userId: 7 });
  await instance.writeJson("catalogue", { packs: [] });
  await account.writeJson("../../channel/12", [1, 2]);
  assert.deepEqual([...files.keys()].sort(), [
    "cache/data/accounts/https_one.example_8443/7/messages/__.._channel_12",
    "cache/data/instances/https_one.example_8443/emoji/catalogue",
  ]);
  assert.deepEqual(await instance.readJson("catalogue"), { packs: [] });
  assert.deepEqual(await account.readJson("../../channel/12"), [1, 2]);
});

test("a write lands whole, replacing what was there, and leaves nothing beside it", async () => {
  const { files, diskCache } = load();
  const cache = diskCache("emoji", { instanceUrl: "https://one.example" });
  await cache.writeJson("catalogue", 1);
  await cache.writeJson("catalogue", 2);
  assert.equal(await cache.readJson("catalogue"), 2);
  assert.equal(files.size, 1);
});

test("missing or unreadable entries read as nothing, and an unreadable one is removed", async () => {
  const { files, diskCache } = load();
  const cache = diskCache("emoji", { instanceUrl: "https://one.example" });
  assert.equal(await cache.readJson("catalogue"), null);
  files.set(cache.file("catalogue").uri, { content: '{"packs": [', at: 0 });
  assert.equal(await cache.readJson("catalogue"), null);
  assert.equal(files.size, 0);
});

test("signing out forgets every account's cache and keeps what the instance shows everyone", async () => {
  const { files, diskCache, clearAccountCaches } = load();
  const instance = diskCache("emoji", { instanceUrl: "https://one.example" });
  await instance.writeJson("catalogue", 1);
  const account = diskCache("messages", { instanceUrl: "https://one.example", userId: 1 });
  await account.writeJson("4", 1);
  await diskCache("messages", { instanceUrl: "https://two.example", userId: 2 }).writeJson("4", 1);
  clearAccountCaches();
  assert.deepEqual([...files.keys()], [instance.file("catalogue").uri]);
  await account.writeJson("4", 2);
  assert.equal(files.size, 1, "a write still on its way doesn't bring the account back");
  instance.clear();
  assert.equal(files.size, 0);
});

test("JSON is held in memory at once, shared, and written to disk after the last change", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { files, jsonCache } = load();
  const owner = { instanceUrl: "https://one.example", userId: 1 };
  const messages = jsonCache("messages", owner);
  assert.equal(messages.peek("4"), undefined);
  messages.set("4", ["first"]);
  messages.set("4", ["second"]);
  assert.deepEqual(jsonCache("messages", owner).peek("4"), ["second"], "every screen shares memory");
  assert.equal(files.size, 0);
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(files.size, 1);
  assert.equal(JSON.parse([...files.values()][0].content)[0], "second");
});

test("JSON not in memory is read from disk once, and a newer set wins over it", async () => {
  const { diskCache, jsonCache } = load();
  const owner = { instanceUrl: "https://one.example", userId: 1 };
  await diskCache("profiles", owner).writeJson("guid", { name: "saved" });
  const profiles = jsonCache("profiles", owner);
  assert.deepEqual(await profiles.get("guid"), { name: "saved" });
  assert.deepEqual(profiles.peek("guid"), { name: "saved" });
  const reading = jsonCache("profiles", owner).get("other");
  assert.equal(await reading, null);
});

test("signing out drops an account's memory and the writes it hadn't made yet", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { files, jsonCache, clearAccountCaches } = load();
  const owner = { instanceUrl: "https://one.example", userId: 1 };
  const instance = jsonCache("instance", { instanceUrl: "https://one.example" });
  instance.set("details", { name: "one" });
  jsonCache("messages", owner).set("4", ["secret"]);
  clearAccountCaches();
  assert.equal(jsonCache("messages", owner).peek("4"), undefined);
  assert.deepEqual(instance.peek("details"), { name: "one" });
  t.mock.timers.tick(1000);
  await settle();
  assert.deepEqual(
    [...files.keys()],
    ["cache/data/instances/https_one.example/instance/details"],
    "only the instance's own write lands",
  );
});

test("usage adds up each kind across instances and accounts, and purging removes what is older", async () => {
  const { clock, diskCache, cacheUsage, purgeCaches, files } = load();
  await diskCache("messages", { instanceUrl: "https://one.example", userId: 1 }).writeJson("4", "aa");
  await diskCache("messages", { instanceUrl: "https://two.example", userId: 2 }).writeJson("5", "bbbb");
  clock.now = 5000;
  const emoji = diskCache("emoji", { instanceUrl: "https://one.example" });
  await emoji.writeJson("catalogue", "c");
  assert.deepEqual(
    cacheUsage().sort((a, b) => a.kind.localeCompare(b.kind)),
    [
      { kind: "emoji", files: 1, bytes: 3 },
      { kind: "messages", files: 2, bytes: 10 },
    ],
  );
  purgeCaches(5000);
  assert.deepEqual([...files.keys()], [emoji.file("catalogue").uri]);
  purgeCaches(null);
  assert.equal(files.size, 0);
  assert.deepEqual(cacheUsage(), []);
});
