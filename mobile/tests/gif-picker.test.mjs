import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const source = new URL("../src/components/GifPickerSheet.tsx", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
});
const evaluate = runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname });

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

function label(tree) {
  if (typeof tree === "string") return tree;
  if (Array.isArray(tree)) return tree.map(label).join("");
  return label(tree?.props?.children ?? "");
}

const gif = (id) => ({
  id,
  provider: "klipy",
  title: `GIF ${id}`,
  token: `<gif:klipy/${id}.webp:100x80>`,
  width: 100,
  height: 80,
  previewUrl: `https://static.klipy.com/${id}.webp`,
  previewWidth: 100,
  previewHeight: 80,
});

function picker(t, { visible = true, autoplayGifs = true } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests = [];
  const selected = [];
  let inner;
  let mounted = false;
  let sheetProps = {
    visible,
    providers: ["klipy", "gifgooder"],
    onClose() {},
    onSelect: (item) => selected.push(item),
  };
  const renderer = createHookRenderer(() => inner.type(inner.props));
  const request = (method, query, options) =>
    new Promise((resolve, reject) => requests.push({ method, query, options, resolve, reject }));
  const modules = {
    react: renderer.react,
    "react-native": {
      ActivityIndicator: "Spinner",
      FlatList: "FlatList",
      Keyboard: { dismiss() {} },
      Pressable: "Pressable",
      TextInput: "TextInput",
      View: "View",
      useWindowDimensions: () => ({ width: 390, height: 844 }),
    },
    "expo-image": { Image: "Image" },
    "@refract-chat/sdk": {
      api: {
        gifs: {
          trending: (options) => request("trending", "", options),
          search: (query, options) => request("search", query, options),
        },
      },
      DEFAULT_GIF_PAGE_SIZE: 24,
      MAX_GIF_QUERY_LENGTH: 100,
    },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../contexts/PreferencesContext": { usePreferences: () => ({ preferences: { autoplayGifs } }) },
    "../theme": {},
    "./Icon": { Icon: "Icon" },
    "./Sheet": { Sheet: "Sheet" },
    "./Text": { Text: "Text" },
  };
  const exports = {};
  evaluate((name) => {
    assert.ok(name in modules, `Unexpected native dependency: ${name}`);
    return modules[name];
  }, exports);

  function updateSheet(patch = {}) {
    sheetProps = { ...sheetProps, ...patch };
    const sheet = exports.GifPickerSheet(sheetProps);
    inner = sheet.props.children.find((child) => child && typeof child.type === "function");
    if (inner) {
      mounted = true;
      renderer.flush();
    } else if (mounted) {
      renderer.unmount();
      mounted = false;
    }
  }
  updateSheet();
  t.after(() => {
    if (mounted) renderer.unmount();
  });

  return {
    requests,
    selected,
    open: () => updateSheet({ visible: true }),
    close: () => updateSheet({ visible: false }),
    get list() {
      return nodes(renderer.tree).find((node) => node.type === "FlatList").props;
    },
    get ids() {
      return this.list.data.map((item) => item.id);
    },
    get tree() {
      return renderer.tree;
    },
    query(value) {
      nodes(renderer.tree)
        .find((node) => node.type === "TextInput")
        .props.onChangeText(value);
      renderer.flush();
    },
    provider(source) {
      nodes(renderer.tree)
        .find((node) => node.props?.accessibilityRole === "tab" && label(node) === source)
        .props.onPress();
      renderer.flush();
    },
    tick(ms) {
      t.mock.timers.tick(ms);
      if (mounted) renderer.flush();
    },
    async settle() {
      await new Promise(setImmediate);
      if (mounted) renderer.flush();
    },
    async respond(index, results, nextPage = null) {
      requests[index].resolve({ success: true, results, nextPage });
      await this.settle();
    },
    retry() {
      const error = this.ids.length ? this.list.ListFooterComponent : this.list.ListEmptyComponent;
      nodes(error)
        .find((node) => node.type === "Pressable" && label(node) === "Try again")
        .props.onPress();
      renderer.flush();
    },
    loadMore() {
      this.list.onEndReached();
      renderer.flush();
    },
  };
}

test("mobile GIF search only mounts while open and combines quick typing into one request", async (t) => {
  const view = picker(t, { visible: false });
  view.tick(1000);
  assert.equal(view.requests.length, 0);
  view.open();
  view.tick(0);
  assert.equal(view.requests[0].method, "trending");
  await view.respond(0, [gif("popular")]);

  view.query("c");
  view.tick(299);
  view.query("ca");
  view.tick(299);
  view.query("  cat  ");
  view.tick(299);
  assert.equal(view.requests.length, 1);
  assert.deepEqual(view.ids, [], "previous results must disappear as soon as the query changes");
  view.tick(1);
  assert.equal(view.requests.length, 2);
  assert.equal(view.requests[1].query, "cat");
});

test("out-of-order responses cannot replace the latest GIF search or restore stale selection", async (t) => {
  const view = picker(t);
  view.tick(0);
  await view.respond(0, [gif("popular")]);
  const oldTile = view.list.renderItem({ item: view.list.data[0] });
  view.query("cats");
  oldTile.props.onPress();
  assert.deepEqual(view.selected, []);
  view.tick(300);
  view.query("dogs");
  assert.equal(view.requests[1].options.signal.aborted, true);
  view.tick(300);
  await view.respond(2, [gif("dog")]);
  await view.respond(1, [gif("cat")]);
  assert.deepEqual(view.ids, ["dog"]);
  view.list.renderItem({ item: view.list.data[0] }).props.onPress();
  assert.equal(view.selected[0].id, "dog");
});

test("changing GIF providers keeps the query and cancels the previous provider's results", async (t) => {
  const view = picker(t);
  view.tick(0);
  view.query("hello");
  view.tick(300);
  view.provider("GifGooder");
  assert.equal(view.requests[1].options.signal.aborted, true);
  assert.deepEqual(view.ids, []);
  view.tick(300);
  assert.equal(view.requests[2].options.provider, "gifgooder");
  assert.equal(view.requests[2].query, "hello");
  await view.respond(2, [{ ...gif("wave"), provider: "gifgooder" }]);
  await view.respond(1, [gif("old")]);
  assert.deepEqual(view.ids, ["wave"]);
  assert.doesNotMatch(label(view.tree), /Powered by KLIPY/);
});

test("GIF pagination deduplicates overlapping results and ignores repeated end events during a request", async (t) => {
  const view = picker(t);
  view.tick(0);
  await view.respond(0, [gif("one"), gif("two")], 2);
  view.loadMore();
  view.loadMore();
  assert.equal(view.requests.length, 2);
  assert.equal(view.requests[1].options.page, 2);
  await view.respond(1, [gif("two"), gif("three"), gif("three")]);
  assert.deepEqual(view.ids, ["one", "two", "three"]);
  view.loadMore();
  assert.equal(view.requests.length, 2, "a null next page ends pagination");
});

test("failed initial and later GIF pages can be retried without losing successful results", async (t) => {
  const view = picker(t);
  view.tick(0);
  view.requests[0].reject(new Error("temporary outage"));
  await view.settle();
  assert.match(label(view.list.ListEmptyComponent), /unavailable/);
  view.retry();
  assert.equal(view.requests[1].options.page, 1);
  await view.respond(1, [gif("one")], 2);
  view.loadMore();
  view.requests[2].reject(new Error("temporary outage"));
  await view.settle();
  assert.deepEqual(view.ids, ["one"]);
  assert.match(label(view.list.ListFooterComponent), /Couldn't load more GIFs/);
  view.retry();
  assert.equal(view.requests[3].options.page, 2);
  await view.respond(3, [gif("two")]);
  assert.deepEqual(view.ids, ["one", "two"]);
});

test("closing the GIF picker cancels both in-flight search and pending debounce", async (t) => {
  const searching = picker(t);
  searching.tick(0);
  searching.close();
  assert.equal(searching.requests[0].options.signal.aborted, true);
  await searching.respond(0, [gif("late")]);
  searching.tick(1000);
  assert.equal(searching.requests.length, 1);
});

test("closing before the debounce expires never sends a hidden GIF search", (t) => {
  const view = picker(t);
  view.tick(0);
  view.query("cats");
  view.close();
  view.tick(1000);
  assert.equal(view.requests.length, 1);
});

test("GIF previews use bounded native rendering and respect disabled autoplay", async (t) => {
  const view = picker(t, { autoplayGifs: false });
  view.tick(0);
  await view.respond(0, [gif("popular")]);
  const tile = view.list.renderItem({ item: view.list.data[0] });
  const image = nodes(tile).find((node) => node.type === "Image");
  assert.equal(image.props.autoplay, false);
  assert.equal(image.props.useAppleWebpCodec, false);
  assert.equal(view.list.numColumns, 2);
  assert.equal(view.list.windowSize, 5);
  assert.match(label(view.tree), /Powered by KLIPY/);
});
