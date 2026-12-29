import assert from "node:assert/strict";
import { test } from "node:test";

import { contentRuns, splitContent } from "../src/lib/messageContent.ts";
import { emojiToken } from "@refract-chat/sdk";
import { nativeModule } from "./helpers/native-module.mjs";

const bellyache = { id: 1, name: "pepe-bellyache", media: { url: "/emoji/bellyache.webp" } };
const emojiByName = new Map([[bellyache.name, bellyache]]);

test("federated emoji use their source file even when the local shortcode matches", () => {
  const mediaGuid = "media:remote.example:11111111-1111-4111-8111-111111111111";
  const token = emojiToken({ name: bellyache.name, mediaGuid, extension: "gif" });
  const [part] = splitContent(token, emojiByName).parts;
  assert.equal(part.kind, "emoji");
  assert.equal(part.emoji.media.url, `/api/v1/media/custom_emoji/${encodeURIComponent(mediaGuid)}`);
  assert.equal(part.text, `:${bellyache.name}:`);
  const [unavailable] = splitContent(
    emojiToken({ name: bellyache.name, mediaGuid: null, extension: null }),
    emojiByName,
  ).parts;
  assert.equal(unavailable.emoji.media, null);
  assert.equal(unavailable.text, `:${bellyache.name}:`);
  assert.deepEqual(splitContent(`\\${token}`, emojiByName).parts, [{ kind: "text", text: `\\${token}` }]);
});

test("typed custom emoji render by name, including hyphens and case-insensitive matches", () => {
  assert.deepEqual(splitContent(":pepe-bellyache:", emojiByName).parts, [
    { kind: "emoji", emoji: bellyache, text: ":pepe-bellyache:" },
  ]);
  const { parts } = splitContent("Hi :PEPE-BELLYACHE:! :unknown: :pepe-bellyache:", emojiByName);
  assert.deepEqual(
    parts.map((part) => part.kind),
    ["text", "emoji", "text", "emoji"],
  );
  assert.equal(parts[1].emoji, bellyache);
  assert.equal(parts[2].text, "! :unknown: ");
});

test("emoji leave code, escapes, unknown names, links and other message tokens intact", () => {
  const literal = "`:pepe-bellyache:` ```\n:pepe-bellyache:\n``` \\:pepe-bellyache: :unknown:";
  // the fenced block is a code block of its own, its shortcode kept as typed
  const fence = "```";
  assert.deepEqual(splitContent(literal, emojiByName).parts, [
    { kind: "text", text: literal.slice(0, literal.indexOf(fence)) },
    { kind: "code", language: null, code: ":pepe-bellyache:" },
    { kind: "text", text: literal.slice(literal.lastIndexOf(fence) + fence.length) },
  ]);
  assert.deepEqual(splitContent(":pepe-bellyache:").parts, [{ kind: "text", text: ":pepe-bellyache:" }]);
  const content = ":pepe-bellyache: <@user:12> https://example.com/:pepe-bellyache:/file <gif:klipy/a.gif:100x100>";
  const { parts, gifs } = splitContent(content, emojiByName);
  assert.deepEqual(
    parts.map((part) => part.kind),
    ["emoji", "text", "mention", "text", "link", "text"],
  );
  assert.equal(parts[4].text, "https://example.com/:pepe-bellyache:/file");
  assert.equal(gifs.length, 1);
  const missingImage = new Map([[bellyache.name, { ...bellyache, media: null }]]);
  assert.deepEqual(splitContent(":pepe-bellyache:", missingImage).parts, [{ kind: "text", text: ":pepe-bellyache:" }]);
});

function emojiHook(t, saved = {}) {
  let session = { status: "signedIn", instanceUrl: "https://one.example", user: { id: 1 } };
  const requests = [];
  const written = [];
  const listEmojis = t.mock.fn(() => new Promise((resolve, reject) => requests.push({ resolve, reject })));
  let currentMount;
  const { useCustomEmoji } = nativeModule("../src/hooks/useCustomEmoji.ts", {
    react: {
      useEffect: (effect) => effect(),
      useSyncExternalStore: (subscribe, getSnapshot) => {
        const mount = currentMount;
        mount.getSnapshot = getSnapshot;
        mount.unsubscribe = subscribe(() => mount.updates++);
        return getSnapshot();
      },
    },
    "@refract-chat/sdk": { api: { emoji: { listEmojis } } },
    "../contexts/SessionContext": { useSession: () => session },
    "../lib/diskCache": {
      diskCache: (kind, { instanceUrl }) => ({
        readJson: async () => saved[instanceUrl] ?? null,
        writeJson: async (key, value) => written.push({ kind, instanceUrl, key, value }),
      }),
    },
  });
  return {
    requests,
    listEmojis,
    written,
    mount(next = session, refresh = false) {
      session = next;
      currentMount = { updates: 0 };
      const mount = currentMount;
      mount.initial = useCustomEmoji(refresh);
      return mount;
    },
  };
}

test("messages load emoji without opening the picker and all consumers share the request", async (t) => {
  const hook = emojiHook(t);
  const firstMessage = hook.mount();
  const secondMessage = hook.mount();
  assert.equal(hook.listEmojis.mock.callCount(), 1);
  assert.equal(firstMessage.initial.byName.size, 0);
  hook.requests[0].resolve({ packs: [{ emojis: [bellyache] }] });
  await new Promise(setImmediate);
  assert.equal(firstMessage.getSnapshot().byName.get(bellyache.name), bellyache);
  assert.equal(secondMessage.getSnapshot(), firstMessage.getSnapshot());
  assert.equal(firstMessage.updates, 1);
  assert.equal(secondMessage.updates, 1);
  assert.equal(hook.mount().initial.emoji[0], bellyache);
  assert.equal(hook.listEmojis.mock.callCount(), 1);
  firstMessage.unsubscribe();
  secondMessage.unsubscribe();
});

test("late emoji requests cannot populate another account or instance", async (t) => {
  const hook = emojiHook(t);
  const firstInstance = hook.mount();
  const secondInstance = hook.mount({ status: "signedIn", instanceUrl: "https://two.example", user: { id: 1 } });
  hook.requests[0].resolve({ packs: [{ emojis: [bellyache] }] });
  await new Promise(setImmediate);
  assert.equal(firstInstance.getSnapshot().emoji[0], bellyache);
  assert.equal(secondInstance.getSnapshot().emoji.length, 0);
  hook.mount({ status: "signedIn", instanceUrl: "https://two.example", user: { id: 2 } });
  assert.equal(hook.listEmojis.mock.callCount(), 3);
  assert.equal(
    hook.mount({ status: "signedOut", instanceUrl: "https://two.example", user: null }).initial.emoji.length,
    0,
  );
  assert.equal(hook.listEmojis.mock.callCount(), 3);
});

test("a failed emoji request can retry when another conversation opens", async (t) => {
  const hook = emojiHook(t);
  hook.mount();
  hook.requests[0].reject(new Error("offline"));
  await new Promise(setImmediate);
  hook.mount();
  assert.equal(hook.listEmojis.mock.callCount(), 2);
});

test("cached emoji refresh on picker opening, expiry and signing back in", async (t) => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const session = { status: "signedIn", instanceUrl: "https://one.example", user: { id: 1 } };
  const hook = emojiHook(t);
  hook.mount(session);
  hook.requests[0].resolve({ packs: [{ emojis: [bellyache] }] });
  await new Promise(setImmediate);
  const picker = hook.mount(session, true);
  assert.equal(hook.listEmojis.mock.callCount(), 2);
  hook.requests[1].resolve({ packs: [] });
  await new Promise(setImmediate);
  assert.equal(picker.getSnapshot().emoji.length, 0, "deleted emoji must leave the resolver");
  hook.mount();
  assert.equal(hook.listEmojis.mock.callCount(), 2);
  now += 5 * 60 * 1000;
  hook.mount();
  assert.equal(hook.listEmojis.mock.callCount(), 3);
  hook.requests[2].resolve({ packs: [] });
  await new Promise(setImmediate);
  hook.mount({ ...session, status: "signedOut", user: null });
  hook.mount(session);
  assert.equal(hook.listEmojis.mock.callCount(), 4);
});

test("the catalogue this phone last saw shows before the instance answers, and is kept for next time", async (t) => {
  const hook = emojiHook(t, { "https://one.example": [{ emojis: [bellyache] }] });
  const message = hook.mount();
  await new Promise(setImmediate);
  assert.equal(message.getSnapshot().byName.get(bellyache.name), bellyache);
  assert.equal(message.getSnapshot().byId.get(bellyache.id), bellyache);
  const renamed = { ...bellyache, name: "bellyache" };
  hook.requests[0].resolve({ packs: [{ emojis: [renamed] }] });
  await new Promise(setImmediate);
  assert.equal(message.getSnapshot().byName.get("bellyache"), renamed);
  assert.deepEqual(hook.written, [
    { kind: "emoji", instanceUrl: "https://one.example", key: "catalogue", value: [{ emojis: [renamed] }] },
  ]);
});

test("a refresh that changes nothing leaves the conversation alone", async (t) => {
  const hook = emojiHook(t);
  const message = hook.mount();
  hook.requests[0].resolve({ packs: [{ emojis: [bellyache] }] });
  await new Promise(setImmediate);
  const before = message.getSnapshot();
  hook.mount(undefined, true);
  hook.requests[1].resolve({ packs: [{ emojis: [{ ...bellyache }] }] });
  await new Promise(setImmediate);
  assert.equal(message.getSnapshot(), before);
  assert.equal(message.updates, 1);
  assert.equal(hook.written.length, 1);
});

test("emoji media sends credentials only to the current instance", () => {
  const { mediaSource } = nativeModule("../src/lib/media.ts", {
    "expo-file-system": {},
    "expo-image-manipulator": {},
    "react-native": { Platform: { OS: "android" } },
    "./diskCache": {},
  });
  const instance = "https://one.example";
  assert.deepEqual(mediaSource(instance, "session", bellyache.media), {
    uri: `${instance}${bellyache.media.url}`,
    headers: { Authorization: "Bearer session" },
  });
  for (const url of [
    "https://two.example/emoji.webp",
    "https://one.example.other.test/emoji.webp",
    "//two.example/emoji.webp",
  ]) {
    assert.equal(mediaSource(instance, "session", { url }).headers, undefined);
  }
});

test("native message rows include custom images inline and enlarge standalone emoji", () => {
  let brokenImages = new Set();
  const createElement = (type, props, ...children) => ({ type, props: { ...props, children } });
  const { MessageItem } = nativeModule("../src/components/MessageItem.tsx", {
    react: {
      __esModule: true,
      default: { createElement },
      memo: (component) => component,
      useMemo: (calculate) => calculate(),
      useState: (initial) =>
        typeof initial === "function"
          ? [brokenImages, (update) => (brokenImages = update(brokenImages))]
          : [initial, () => {}],
    },
    "react-native": { Image: "Image", Pressable: "Pressable", View: "View", Alert: {} },
    "@refract-chat/sdk": {},
    "../contexts/DataContext": { useData: () => ({ displayName: () => "Someone", findUser: () => undefined }) },
    "../contexts/SessionContext": {
      useSession: () => ({ user: { id: 1 }, instanceUrl: "https://one.example", token: "session" }),
    },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
    "../contexts/UserProfileContext": { useUserProfile: () => ({}) },
    "../hooks/useMentionLabel": { useMentionLabel: () => () => "Someone" },
    "../hooks/useCustomEmoji": { useCustomEmoji: () => ({ byName: emojiByName }) },
    "../lib/format": { formatTime: () => "10:00" },
    "../lib/links": {},
    "../lib/media": { mediaSource: (instance, _token, media) => ({ uri: `${instance}${media.url}` }) },
    "../lib/messageContent": { contentRuns, splitContent },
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
  const allImages = (node) => {
    if (!node || typeof node !== "object") return [];
    if (Array.isArray(node)) return node.flatMap(allImages);
    return [...(node.type === "Image" ? [node] : []), ...allImages(node.props?.children)];
  };
  for (const [content, size] of [
    [":pepe-bellyache:", 48],
    ["Hey :pepe-bellyache:!", 22],
  ]) {
    const row = MessageItem({ message: { createdBy: 2, content, createdAt: 0 }, serverId: null });
    const images = allImages(row);
    assert.equal(images.length, 1);
    assert.equal(images[0].props.source.uri, "https://one.example/emoji/bellyache.webp");
    assert.equal(images[0].props.accessibilityLabel, ":pepe-bellyache:");
    assert.deepEqual(images[0].props.style, { width: size, height: size });
  }
  const message = { createdBy: 2, content: ":pepe-bellyache:", createdAt: 0 };
  const row = MessageItem({ message, serverId: null });
  allImages(row)[0].props.onError();
  const fallback = MessageItem({ message, serverId: null });
  assert.equal(allImages(fallback).length, 0);
  assert.ok(JSON.stringify(fallback).includes(":pepe-bellyache:"), "broken emoji preserve the original token");
});

test("code blocks are lifted out whole, as the web shows them, and split the text into runs", () => {
  const NL = String.fromCharCode(10);
  const FENCE = "```";
  const content = ["look :pepe-bellyache:", FENCE + "ts", "const a = ':pepe-bellyache:';", FENCE, "after"].join(NL);
  const { parts } = splitContent(content, emojiByName);
  assert.deepEqual(
    parts.map((part) => part.kind),
    ["text", "emoji", "code", "text"],
  );
  // the code keeps its shortcode as typed, and the newlines around the fences go with it
  assert.deepEqual(parts[2], { kind: "code", language: "ts", code: "const a = ':pepe-bellyache:';" });
  assert.equal(parts[3].text, "after");
  assert.deepEqual(
    contentRuns(parts).map((run) => [run.kind, run.start]),
    [
      ["text", 0],
      ["code", 2],
      ["text", 3],
    ],
  );
  // a message that is only code still has something to show
  assert.equal(splitContent([FENCE, "x", FENCE].join(NL)).parts.length, 1);
  // so are escaped fences
  const escaped = ["\\" + FENCE + "js", "x", "\\" + FENCE].join(NL);
  assert.deepEqual(splitContent(escaped).parts, [{ kind: "text", text: escaped }]);
  // an unclosed fence is just text
  assert.deepEqual(splitContent(FENCE + "py").parts, [{ kind: "text", text: FENCE + "py" }]);
});
