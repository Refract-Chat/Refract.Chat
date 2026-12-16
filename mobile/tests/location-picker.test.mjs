import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import * as sdk from "@refract-chat/sdk";
import ts from "typescript";

const MAP_LABEL = "Location map. Drag to move, pinch to zoom and tap to drop a pin.";
const touch = (id, x, y) => ({ identifier: id, pageX: x + 37, pageY: y + 81, locationX: x, locationY: y });
const touchEvent = (touches, changed = touches[0]) => ({
  nativeEvent: { ...changed, touches, changedTouches: changed ? [changed] : [] },
});
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-7, `${message}: ${actual} vs ${expected}`);
const sameLocation = (actual, expected) => {
  near(actual.latitude, expected.latitude, "latitude");
  near(actual.longitude, expected.longitude, "longitude");
};

async function picker({ height = 800, locate = async () => ({ latitude: -31.9523, longitude: 115.8613 }) } = {}) {
  const hooks = [];
  const cleanups = [];
  const locationRequests = [];
  let cursor = 0;
  const state = (initial) => {
    const index = cursor++;
    if (!(index in hooks)) hooks[index] = initial;
    return [hooks[index], (next) => (hooks[index] = typeof next === "function" ? next(hooks[index]) : next)];
  };
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } }),
    useState: state,
    useRef: (initial) => state({ current: initial })[0],
    useMemo: (create) => create(),
    useEffect: (effect) => {
      const [installed, install] = state(false);
      if (!installed) {
        install(true);
        cleanups.push(effect());
      }
    },
  };
  const selected = [];
  const modules = {
    react: React,
    "react-native": {
      Keyboard: { dismiss() {} },
      Linking: { openURL() {} },
      PanResponder: { create: (config) => ({ panHandlers: config }) },
      Pressable: "Pressable",
      TextInput: "TextInput",
      View: "View",
      useWindowDimensions: () => ({ height, width: 400 }),
    },
    "expo-image": { Image: "Image" },
    "@refract-chat/sdk": sdk,
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../lib/applicationId": { applicationId: "chat.refract.app" },
    "../lib/currentLocation": {
      currentLocation: (isCurrent) => {
        locationRequests.push(isCurrent);
        return locate(isCurrent);
      },
      CurrentLocationError: Error,
    },
    "../theme": { radius: {} },
    "./Button": { Button: "Button" },
    "./Icon": { Icon: "Icon" },
    "./Sheet": { Sheet: "Sheet", SheetScrollView: "SheetScrollView" },
    "./Text": { Text: "Text" },
  };
  const source = new URL("../src/components/LocationPickerSheet.tsx", import.meta.url);
  const { outputText } = ts.transpileModule(await readFile(source, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  });
  const exports = {};
  runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname })((name) => {
    assert.ok(name in modules, `Unexpected dependency: ${name}`);
    return modules[name];
  }, exports);
  const sheet = exports.LocationPickerSheet({ visible: true, onClose() {}, onSelect: (url) => selected.push(url) });
  const component = sheet.props.children[0];
  let tree;
  const render = () => {
    cursor = 0;
    tree = component.type(component.props);
  };
  const all = () => {
    const visit = (node) =>
      node && typeof node === "object" ? [node, ...(node.props?.children ?? []).flatMap(visit)] : [];
    return visit(tree);
  };
  render();
  const find = (key, value) => all().find((node) => node.props[key] === value)?.props;
  const tiles = () =>
    all()
      .filter((node) => node.type === "Image")
      .map((node) => node.props);
  const tileView = () => {
    const tile = tiles()[0];
    const [, z, x, y] = tile.source.uri.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/);
    return { tile, x: +x, y: +y, zoom: +z + Math.log2(tile.style.width / sdk.MAP_TILE_SIZE) };
  };
  return {
    render,
    selected,
    locationRequests,
    unmount: () => cleanups.forEach((cleanup) => cleanup?.()),
    find,
    tiles,
    scroll: () => all().find((node) => node.type === "SheetScrollView")?.props,
    layout(width = 360, height = 256) {
      find("accessibilityLabel", MAP_LABEL).onLayout({ nativeEvent: { layout: { width, height } } });
      render();
    },
    gesture(name, touches, changed = touches[0], commit = true) {
      find("accessibilityLabel", MAP_LABEL)[name](touchEvent(touches, changed));
      if (commit) render();
    },
    tap(x, y, id = 1) {
      const point = touch(id, x, y);
      this.gesture("onPanResponderGrant", [point]);
      this.gesture("onPanResponderEnd", [], point);
      this.gesture("onPanResponderRelease", [], point);
    },
    zoom: () => tileView().zoom,
    at(x, y) {
      const { tile, x: column, y: row, zoom } = tileView();
      return sdk.unprojectMapLocation(
        column * tile.style.width + x - tile.style.left,
        row * tile.style.height + y - tile.style.top,
        zoom,
      );
    },
  };
}

test("a phone can drop and share a pin without sending until Add location is chosen", async () => {
  const map = await picker();
  assert.equal(map.find("title", "Add location").disabled, true);
  map.layout();
  const tiles = map.tiles();
  assert.ok(tiles.length > 0 && tiles.length <= 9);
  for (const tile of tiles) {
    assert.match(tile.source.uri, /^https:\/\/tile\.openstreetmap\.org\/2\/\d+\/\d+\.png$/);
    assert.match(tile.source.headers["User-Agent"], /Refract.Chat/);
    assert.equal(tile.cachePolicy, "disk");
  }
  map.tap(180, 128);
  assert.equal(map.find("title", "Add location").disabled, false);
  assert.deepEqual(map.selected, []);
  map.find("title", "Add location").onPress();
  const shared = sdk.parseOpenStreetMapLocation(map.selected[0]);
  assert.deepEqual(shared.marker, { latitude: 20, longitude: 0 });
  assert.deepEqual(shared.center, { latitude: 20, longitude: 0 });
  assert.equal(shared.zoom, 2);
  assert.equal(shared.width, 360);
  assert.equal(shared.height, 256);
});

test("current location waits for a user tap, centers the map and drops a pin without sending", async () => {
  const map = await picker();
  map.layout();
  assert.equal(map.locationRequests.length, 0);
  const button = map.find("title", "Use my current location");
  button.onPress();
  map.render();
  assert.equal(map.locationRequests.length, 1);
  assert.equal(map.find("title", "Use my current location").loading, true);
  await new Promise((resolve) => setImmediate(resolve));
  map.render();
  assert.equal(map.find("accessibilityLabel", "Latitude").value, "-31.952300");
  assert.equal(map.find("accessibilityLabel", "Longitude").value, "115.861300");
  assert.equal(map.zoom(), 15);
  assert.equal(map.find("title", "Use my current location").loading, false);
  assert.deepEqual(map.selected, []);
  map.find("title", "Add location").onPress();
  const shared = sdk.parseOpenStreetMapLocation(map.selected[0]);
  assert.deepEqual(shared.marker, { latitude: -31.9523, longitude: 115.8613 });
  assert.deepEqual(shared.center, shared.marker);
});

test("denied current location leaves manual pin selection usable", async () => {
  const map = await picker({
    locate: async () => {
      throw new Error("Location access wasn't allowed.");
    },
  });
  map.layout();
  map.find("title", "Use my current location").onPress();
  await new Promise((resolve) => setImmediate(resolve));
  map.render();
  assert.ok(map.find("accessibilityRole", "alert"));
  assert.equal(map.find("title", "Use my current location").loading, false);
  map.tap(180, 128);
  assert.equal(map.find("title", "Add location").disabled, false);
  map.find("title", "Add location").onPress();
  assert.deepEqual(sdk.parseOpenStreetMapLocation(map.selected[0]).marker, { latitude: 20, longitude: 0 });
});

test("pending current location cannot overwrite a manual pin or update a closed picker", async () => {
  let resolve;
  const pending = new Promise((done) => {
    resolve = done;
  });
  const map = await picker({ locate: () => pending });
  map.layout();
  const button = map.find("title", "Use my current location");
  button.onPress();
  button.onPress();
  assert.equal(map.locationRequests.length, 1, "duplicate taps share the in-flight request");
  map.tap(180, 128);
  assert.equal(map.locationRequests[0](), false);
  resolve({ latitude: -31.9523, longitude: 115.8613 });
  await new Promise((done) => setImmediate(done));
  map.render();
  assert.equal(map.find("accessibilityLabel", "Latitude").value, "20.000000");

  const closing = await picker({ locate: () => new Promise(() => {}) });
  closing.find("title", "Use my current location").onPress();
  assert.equal(closing.locationRequests[0](), true);
  closing.unmount();
  assert.equal(closing.locationRequests[0](), false);
});

test("coordinate entry validates a pin and zooms to the chosen place", async () => {
  const map = await picker();
  map.layout();
  map.find("accessibilityLabel", "Latitude").onChangeText("-31.9523");
  map.find("accessibilityLabel", "Longitude").onChangeText("115.8613");
  map.render();
  map.find("title", "Go").onPress();
  map.render();
  map.find("title", "Add location").onPress();
  const shared = sdk.parseOpenStreetMapLocation(map.selected[0]);
  assert.deepEqual(shared.marker, { latitude: -31.9523, longitude: 115.8613 });
  assert.deepEqual(shared.center, shared.marker);
  assert.equal(shared.zoom, 15);
  const invalid = await picker();
  invalid.find("accessibilityLabel", "Latitude").onChangeText("91");
  invalid.find("accessibilityLabel", "Longitude").onChangeText("0");
  invalid.render();
  invalid.find("title", "Go").onPress();
  invalid.render();
  assert.equal(invalid.find("title", "Add location").disabled, true);
  assert.ok(invalid.find("accessibilityRole", "alert"));
});

test("pinches zoom continuously around a moving focal point without moving the chosen pin", async () => {
  const map = await picker();
  map.layout();
  map.tap(180, 128);
  const anchor = map.at(120, 96);
  map.gesture("onPanResponderGrant", [touch(1, 70, 96), touch(2, 170, 96)]);
  map.gesture("onPanResponderMove", [touch(1, 65, 112), touch(2, 215, 112)]);
  near(map.zoom(), 2 + Math.log2(1.5), "fractional zoom");
  sameLocation(map.at(140, 112), anchor);
  assert.equal(map.find("accessibilityLabel", "Latitude").value, "20.000000");
  assert.equal(map.find("accessibilityLabel", "Longitude").value, "0.000000");
  map.gesture("onPanResponderEnd", [], touch(2, 215, 112));
  map.gesture("onPanResponderRelease", [], touch(2, 215, 112));

  // A second pinch starts from the preceding fractional view.
  const nextAnchor = map.at(180, 128);
  map.gesture("onPanResponderGrant", [touch(3, 80, 128), touch(4, 280, 128)]);
  map.gesture("onPanResponderMove", [touch(4, 230, 128), touch(3, 130, 128)]);
  near(map.zoom(), 2 + Math.log2(0.75), "repeated fractional zoom");
  sameLocation(map.at(180, 128), nextAnchor);
  map.gesture("onPanResponderRelease", [], touch(4, 230, 128));
  map.find("title", "Add location").onPress();
  const shared = sdk.parseOpenStreetMapLocation(map.selected[0]);
  assert.deepEqual(shared.marker, { latitude: 20, longitude: 0 });
  near(shared.zoom, map.zoom(), "shared fractional zoom");
});

test("one finger pans after a pinch without jumping or accidentally dropping a pin", async () => {
  const map = await picker();
  map.layout();
  map.gesture("onPanResponderGrant", [touch(1, 100, 100)]);
  map.gesture("onPanResponderMove", [touch(1, 130, 110)]);
  const anchor = map.at(230, 110);
  map.gesture("onPanResponderStart", [touch(1, 130, 110), touch(2, 230, 110)]);
  // Touch order is not an identity. A lift can arrive before React commits
  // the pinch move; the following pan must still start from its new view.
  map.gesture("onPanResponderMove", [touch(2, 310, 120), touch(1, 110, 120)], undefined, false);
  map.gesture("onPanResponderEnd", [touch(2, 310, 120)], undefined, false);
  map.gesture("onPanResponderMove", [touch(2, 340, 140)]);
  sameLocation(map.at(340, 140), anchor);
  near(map.zoom(), 3, "pinch zoom followed by pan");
  map.gesture("onPanResponderEnd", [], touch(2, 340, 140));
  map.gesture("onPanResponderRelease", [], touch(2, 340, 140));
  assert.equal(map.find("title", "Add location").disabled, true);
  const selected = map.at(180, 128);
  map.tap(180, 128, 3);
  assert.equal(map.find("accessibilityLabel", "Latitude").value, selected.latitude.toFixed(6));
  assert.equal(map.find("accessibilityLabel", "Longitude").value, selected.longitude.toFixed(6));
});

test("a drag that returns to its starting point and a cancelled pinch never become taps", async () => {
  const map = await picker();
  map.layout();
  const original = map.at(180, 128);
  map.gesture("onPanResponderGrant", [touch(1, 180, 128)]);
  map.gesture("onPanResponderMove", [touch(1, 230, 148)]);
  map.gesture("onPanResponderMove", [touch(1, 180, 128)]);
  sameLocation(map.at(180, 128), original);
  map.gesture("onPanResponderRelease", [], touch(1, 180, 128));
  assert.equal(map.find("title", "Add location").disabled, true);
  map.gesture("onPanResponderGrant", [touch(2, 130, 128), touch(3, 230, 128)]);
  map.gesture("onPanResponderMove", [touch(2, 80, 128), touch(3, 280, 128)]);
  map.gesture("onPanResponderTerminate", []);
  assert.equal(map.find("title", "Add location").disabled, true);
  const anchor = map.at(180, 128);
  map.gesture("onPanResponderGrant", [touch(4, 180, 128)]);
  map.gesture("onPanResponderMove", [touch(4, 210, 148)]);
  sameLocation(map.at(210, 148), anchor);
  map.gesture("onPanResponderRelease", [], touch(4, 210, 148));
  map.tap(180, 128, 5);
  assert.equal(map.find("title", "Add location").disabled, false);
});

test("pinches respect both zoom limits and do not select a place", async () => {
  const map = await picker();
  map.layout();
  map.gesture("onPanResponderGrant", [touch(1, 130, 128), touch(2, 230, 128)]);
  map.gesture("onPanResponderMove", [touch(1, 179.5, 128), touch(2, 180.5, 128)]);
  near(map.zoom(), sdk.MAP_MIN_ZOOM, "minimum zoom");
  assert.equal(map.find("title", "−").disabled, true);
  map.gesture("onPanResponderRelease", [], touch(2, 180.5, 128));
  map.find("accessibilityLabel", "Latitude").onChangeText("0");
  map.find("accessibilityLabel", "Longitude").onChangeText("0");
  map.render();
  map.find("title", "Go").onPress();
  map.render();
  map.gesture("onPanResponderGrant", [touch(3, 175, 128), touch(4, 185, 128)]);
  map.gesture("onPanResponderMove", [touch(3, 20, 128), touch(4, 340, 128)]);
  near(map.zoom(), sdk.MAP_MAX_ZOOM, "maximum zoom");
  assert.equal(map.find("title", "+").disabled, true);
  map.gesture("onPanResponderRelease", [], touch(4, 340, 128));
  assert.equal(map.find("accessibilityLabel", "Latitude").value, "0.000000");
  assert.equal(map.find("accessibilityLabel", "Longitude").value, "0.000000");
});

test("short-screen location modals scroll their controls while map touches keep gesture priority", async () => {
  const map = await picker({ height: 400 });
  assert.ok(map.scroll(), "coordinates, map, attribution and actions belong to the scrolling body");
  assert.equal(map.scroll().keyboardShouldPersistTaps, "handled");
  assert.equal(map.scroll().fill, true, "the fixed-height picker fills both native scroll containers");
  assert.ok(map.find("title", "Add location"));
  const surface = map.find("accessibilityLabel", MAP_LABEL);
  assert.equal(surface.onStartShouldSetPanResponder(), true);
  assert.equal(surface.onMoveShouldSetPanResponder(), true);
  assert.equal(surface.onPanResponderTerminationRequest(), false);
});

test("sharing captures the panned view, fractional zoom and viewport independently from the pin", async () => {
  const map = await picker();
  map.layout(400, 200);
  map.tap(200, 100);
  map.gesture("onPanResponderGrant", [touch(1, 200, 100)]);
  map.gesture("onPanResponderMove", [touch(1, 240, 130)]);
  map.gesture("onPanResponderRelease", [], touch(1, 240, 130));
  map.gesture("onPanResponderGrant", [touch(2, 150, 100), touch(3, 250, 100)]);
  map.gesture("onPanResponderMove", [touch(2, 125, 100), touch(3, 275, 100)]);
  map.gesture("onPanResponderRelease", [], touch(3, 275, 100));
  const visibleCenter = map.at(200, 100);
  map.find("title", "Add location").onPress();
  const shared = sdk.parseOpenStreetMapLocation(map.selected[0]);
  assert.deepEqual(shared.marker, { latitude: 20, longitude: 0 });
  assert.notDeepEqual(shared.center, shared.marker);
  assert.deepEqual(shared.center, {
    latitude: Number(visibleCenter.latitude.toFixed(6)),
    longitude: Number(visibleCenter.longitude.toFixed(6)),
  });
  near(shared.zoom, 2 + Math.log2(1.5), "captured fractional zoom");
  assert.equal(shared.width, 400);
  assert.equal(shared.height, 200);
  assert.equal(new URL(shared.url).searchParams.has("refract_view"), false, "opening the map uses a normal OSM URL");
});
