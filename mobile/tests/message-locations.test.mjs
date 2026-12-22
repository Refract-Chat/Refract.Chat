import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@refract-chat/sdk";
import { contentRuns, splitContent, previewText } from "../src/lib/messageContent.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";
import { nativeModule } from "./helpers/native-module.mjs";

function descendants(node) {
  if (Array.isArray(node)) return node.flatMap(descendants);
  if (!node || typeof node !== "object") return [];
  return [node, ...descendants(node.props?.children)];
}

const url = "https://www.openstreetmap.org/?mlat=-31.9523&mlon=115.8613#map=14/-31.95/115.86";
const location = {
  marker: { latitude: -31.9523, longitude: 115.8613 },
  center: { latitude: -31.95, longitude: 115.86 },
  zoom: 14.5,
  width: 720,
  height: 360,
  url,
};

function preview(t, value = location) {
  const open = t.mock.fn(async () => {});
  const onLongPress = t.mock.fn();
  const chooseMap = t.mock.fn(async () => {});
  let Component;
  const renderer = createHookRenderer(() => Component({ location: value, onLongPress }));
  ({ LocationPreview: Component } = nativeModule("../src/components/LocationPreview.tsx", {
    react: renderer.react,
    "react-native": {
      Alert: { alert() {} },
      Pressable: "Pressable",
      View: "View",
    },
    "expo-image": { Image: "Image" },
    "expo-clipboard": { setStringAsync: async () => {} },
    "@refract-chat/sdk": sdk,
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../lib/applicationId": { applicationId: "chat.refract.app" },
    "../lib/links": { openExternalUrl: open },
    "../lib/mapApps": { openLocationInMaps: chooseMap },
    "../theme": { radius: {} },
    "./Icon": { Icon: "Icon" },
    "./Text": { Text: "Text" },
  }));
  let tree = renderer.flush();
  const all = () => descendants(tree);
  const frame = () => all().find((node) => node.props.accessibilityLabel?.startsWith("Open shared location"));
  const tiles = () => all().filter((node) => node.type === "Image");
  // Map markers live in non-interactive overlays; controls can also use a map-pin icon.
  const markers = () =>
    all()
      .filter((node) => node.type === "View" && node.props.pointerEvents === "none")
      .flatMap((node) => descendants(node.props.children))
      .filter((node) => node.type === "Icon" && node.props.name === "map-pin");
  const at = (x, y) => {
    const tile = tiles()[0].props;
    const [, z, column, row] = tile.source.uri.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/);
    const scale = tile.style.width / 256;
    return sdk.unprojectLocation(
      +column * 256 + (x - tile.style.left) / scale,
      +row * 256 + (y - tile.style.top) / scale,
      +z,
    );
  };
  t.after(() => renderer.unmount());
  return {
    open,
    chooseMap,
    onLongPress,
    all,
    frame,
    tiles,
    markers,
    at,
    render: () => (tree = renderer.flush()),
    layout(width) {
      tree.props.onLayout({ nativeEvent: { layout: { width } } });
      tree = renderer.flush();
    },
  };
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} vs ${expected}`);

test("native map previews preserve the sender's center, fractional zoom, marker and aspect ratio at different widths", (t) => {
  const view = preview(t);
  assert.equal(view.markers().length, 1);
  assert.deepEqual(view.frame().props.style[1], { width: 300, height: 150 });
  const center = view.at(150, 75);
  near(center.latitude, location.center.latitude);
  near(center.longitude, location.center.longitude);
  const markerNode = view
    .all()
    .find(
      (node) =>
        node.type === "View" &&
        descendants(node.props.children).some((child) => child.type === "Icon" && child.props.name === "map-pin"),
    );
  // The marker scales with the captured frame and places its bottom tip at the pin.
  const marker = view
    .all()
    .find(
      (node) =>
        node.type === "View" &&
        !Array.isArray(node.props.style) &&
        typeof node.props.style?.left === "number" &&
        descendants(node.props.children).some((child) => child.type === "Icon"),
    );
  assert.ok(markerNode && marker);
  const markerIcon = descendants(marker).find((node) => node.type === "Icon");
  near(markerIcon.props.size, (28 * 300) / location.width);
  const pin = view.at(
    marker.props.style.left + markerIcon.props.size / 2,
    marker.props.style.top + markerIcon.props.size,
  );
  near(pin.latitude, location.marker.latitude);
  near(pin.longitude, location.marker.longitude);
  for (const tile of view.tiles()) {
    assert.match(tile.props.source.uri, /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
    assert.match(tile.props.source.headers["User-Agent"], /Refract.Chat/);
    assert.equal(tile.props.source.headers.Authorization, undefined);
    assert.equal(tile.props.cachePolicy, "disk");
  }
  assert.ok(view.tiles().length <= 30, "only the sender's visible viewport is requested");
  view.layout(220);
  near(view.frame().props.style[1].width, 220);
  near(view.frame().props.style[1].height, 110);
  const smallerCenter = view.at(110, 55);
  near(smallerCenter.latitude, location.center.latitude);
  near(smallerCenter.longitude, location.center.longitude);
});

test("map previews choose a maps app, keep attribution visible, and preserve long-press actions after tile failures", async (t) => {
  const view = preview(t);
  let stopped = 0;
  const event = { stopPropagation: () => stopped++ };
  view.frame().props.onPress(event);
  assert.deepEqual(view.chooseMap.mock.calls[0].arguments, [location]);
  assert.equal(view.open.mock.callCount(), 0);
  await new Promise((resolve) => setImmediate(resolve));
  view.frame().props.onLongPress(event);
  assert.equal(view.onLongPress.mock.callCount(), 1);
  const attribution = view.all().find((node) => node.props.accessibilityLabel === "OpenStreetMap attribution");
  assert.ok(attribution);
  assert.ok(descendants(attribution).some((node) => node.props.children?.includes("© OpenStreetMap contributors")));
  attribution.props.onPress(event);
  assert.deepEqual(view.open.mock.calls[0].arguments, ["https://www.openstreetmap.org/copyright"]);
  assert.equal(stopped, 3);
  view.tiles()[0].props.onError();
  view.render();
  assert.ok(
    view.all().some((node) => node.props.children?.includes("Map preview couldn't load. Tap to open location.")),
  );
  view.frame().props.onPress(event);
  assert.equal(view.chooseMap.mock.callCount(), 2);
});

test("a marker panned outside the shared viewport is not moved into the preview", (t) => {
  const view = preview(t, { ...location, marker: { latitude: 0, longitude: 0 } });
  assert.equal(view.markers().length, 0);
  const center = view.at(150, 75);
  near(center.latitude, location.center.latitude);
  near(center.longitude, location.center.longitude);

  assert.equal(
    view.all().some((node) => node.props.accessibilityLabel === "Return to pin"),
    false,
  );
  assert.equal(
    view.all().some((node) => node.props.accessibilityLabel?.startsWith("Zoom")),
    false,
  );
  assert.equal(
    view.all().some((node) => Object.keys(node.props).some((key) => /PanResponder|ResponderCapture/.test(key))),
    false,
  );
});

test("native message parsing replaces existing OpenStreetMap pins with previews while protected text stays literal", () => {
  const parsed = splitContent(url);
  assert.deepEqual(parsed.parts, []);
  assert.equal(parsed.locations.length, 1);
  assert.equal(parsed.locations[0].marker.latitude, -31.9523);
  const mixed = splitContent(`Meet <@user:12> here: ${url} and https://example.com <gif:klipy/a.gif:100x100>`);
  assert.equal(mixed.locations.length, 1);
  assert.equal(mixed.gifs.length, 1);
  assert.ok(mixed.parts.some((part) => part.kind === "mention"));
  assert.deepEqual(
    mixed.parts.filter((part) => part.kind === "link").map((part) => part.href),
    ["https://example.com/"],
  );
  for (const protectedText of [`\`${url}\``, `\`\`\`${url}\`\`\``, `\\${url}`, `||${url}||`]) {
    assert.deepEqual(splitContent(protectedText).locations, []);
  }
});

test("native message rows render map and GIF previews in source order without a duplicate raw map link", () => {
  const React = {
    __esModule: true,
    default: { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) },
    memo: (component) => component,
    useMemo: (calculate) => calculate(),
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
  };
  const { MessageItem } = nativeModule("../src/components/MessageItem.tsx", {
    react: React,
    "react-native": { Alert: {}, Image: "Image", Pressable: "Pressable", View: "View" },
    "../contexts/DataContext": { useData: () => ({ displayName: () => "Someone", findUser: () => null }) },
    "../contexts/SessionContext": { useSession: () => ({ user: { id: 1 } }) },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../contexts/UserProfileContext": { useUserProfile: () => ({}) },
    "../hooks/useMentionLabel": { useMentionLabel: () => () => "Someone" },
    "../hooks/useCustomEmoji": { useCustomEmoji: () => ({ byName: new Map() }) },
    "../lib/format": {},
    "../lib/links": {},
    "../lib/media": {},
    "../lib/messageContent": { contentRuns, splitContent, previewText },
    "../lib/messageRows": { messageSendStatus: () => null },
    "../theme": {},
    "./AttachmentImage": {},
    "./AttachmentFile": { AttachmentFile: "AttachmentFile" },
    "./AttachmentVideo": {},
    "./Avatar": {},
    "./BotBadge": {},
    "./CodeBlock": { CodeBlock: "CodeBlock" },
    "./DeliveryMark": { DeliveryMark: "DeliveryMark" },
    "./MediaImage": { MediaImage: "MediaImage" },
    "./Icon": {},
    "./MessageGif": { MessageGif: "MessageGif" },
    "./LocationPreview": { LocationPreview: "LocationPreview" },
    "./SwipeToReply": { SwipeToReply: "SwipeToReply" },
    "./Text": { Text: "Text" },
    "./UserPressable": {},
    "./ServerInviteCard": { ServerInviteCard: "ServerInviteCard" },
  });
  const message = { id: 1, createdBy: 2, content: `${url} <gif:klipy/a.gif:100x100>`, createdAt: 0 };
  const row = MessageItem({ message, serverId: null });
  const nodes = descendants(row);
  assert.deepEqual(
    nodes.filter((node) => ["LocationPreview", "MessageGif"].includes(node.type)).map((node) => node.type),
    ["LocationPreview", "MessageGif"],
  );
  assert.equal(
    nodes.some((node) => node.type === "Text" && node.props.accessibilityRole === "link"),
    false,
  );
  const hidden = MessageItem({ message: { ...message, hiddenReason: "ban" }, serverId: null });
  assert.equal(
    descendants(hidden).some((node) => node.type === "LocationPreview"),
    false,
  );
});
