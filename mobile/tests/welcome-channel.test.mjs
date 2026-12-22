import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import * as permissions from "../src/lib/serverSettings.ts";
import { contentRuns, previewText, splitContent } from "../src/lib/messageContent.ts";
import * as messageRows from "../src/lib/messageRows.ts";
import * as deliveryStore from "../src/lib/deliveries.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";

const visit = (node) =>
  node && typeof node === "object" ? [node, ...(node.props?.children ?? []).flatMap(visit)] : [];
const tick = () => new Promise(setImmediate);
const channel = (id, name, type = sdk.ChannelType.SERVER_TEXT, serverId = 1) => ({ id, name, type, serverId });
const textChannels = [channel(3, "welcome"), channel(4, "lobby")];

function evaluate(relative, modules) {
  const source = new URL(relative, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  });
  const exports = {};
  runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname })((name) => {
    assert.ok(name in modules, `Unexpected native dependency: ${name}`);
    return modules[name];
  }, exports);
  return exports;
}

function settings(t, { channels = textChannels, welcomeChannelId = null, manage = true, loaded = true, save } = {}) {
  let server = {
    id: 1,
    name: "Community",
    description: null,
    color: null,
    config: JSON.stringify({ welcomeChannelId, afkTimeoutSeconds: 60 }),
    createdBy: manage ? 10 : 1,
    members: [{ userId: 10, roles: [{ serverPermissionMask: sdk.serverPermissions.update_channels.toString(16) }] }],
  };
  let session = { user: { id: 10 }, instanceUrl: "https://one.example", token: "session" };
  let channelsByServer = loaded ? { 1: { channels, categories: [] } } : {};
  const saves = [];
  const alerts = [];
  const loadServerChannels = t.mock.fn(async () => {});
  const data = () => ({
    servers: [server],
    channelsByServer,
    loadServerChannels,
    async updateServer(id, changes) {
      saves.push([id, changes]);
      if (save) return save(id, changes);
      const { welcomeChannelId, afkTimeoutSeconds, ...fields } = changes;
      const config = JSON.parse(server.config);
      if (welcomeChannelId !== undefined) config.welcomeChannelId = welcomeChannelId;
      if (afkTimeoutSeconds !== undefined) config.afkTimeoutSeconds = afkTimeoutSeconds;
      server = { ...server, ...fields, config: JSON.stringify(config) };
      return server;
    },
  });
  let Form;
  const navigation = { goBack() {}, navigate() {} };
  const renderer = createHookRenderer(() => Form({ server, navigation }));
  const modules = {
    react: renderer.react,
    "react-native": {
      Alert: { alert: (...args) => alerts.push(args) },
      Image: "Image",
      ScrollView: "ScrollView",
      View: "View",
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        server: {
          updateServer() {
            throw new Error("Use shared data to save settings");
          },
        },
      },
    },
    "../components/Avatar": { Avatar: "Avatar" },
    "../components/Button": { Button: "Button" },
    "../components/Screen": { Screen: "Screen" },
    "../components/ScreenHeader": { ScreenHeader: "ScreenHeader" },
    "../components/SettingsRows": { Card: "Card", Hint: "Hint", Row: "Row", SectionLabel: "SectionLabel" },
    "../components/TextField": { TextField: "TextField" },
    "../contexts/DataContext": { useData: data },
    "../contexts/SessionContext": { useSession: () => session },
    "../contexts/ThemeContext": { makeStyles: () => () => ({}) },
    "../lib/media": { mediaSource: () => null },
    "../lib/profileMedia": { pickProfilePicture: async () => null, uploadProfilePicture() {} },
    "../lib/serverSettings": permissions,
  };
  const { ServerSettingsScreen } = evaluate("../src/screens/ServerSettingsScreen.tsx", modules);
  Form = visit(ServerSettingsScreen({ navigation, route: { params: { serverId: 1 } } })).find(
    (node) => typeof node.type === "function",
  ).type;
  renderer.flush();
  t.after(() => renderer.unmount());
  return {
    renderer,
    saves,
    alerts,
    loadServerChannels,
    find: (key, value) => visit(renderer.tree).find((node) => node.props[key] === value)?.props,
    rows: () => {
      const selector = visit(renderer.tree).find(
        (node) =>
          node.type === "Card" &&
          node.props.children.some((child) => child?.props?.icon === "hash" && child.props.label === "Disabled"),
      );
      return visit(selector)
        .filter((node) => node.type === "Row")
        .map((node) => node.props);
    },
    channels(next) {
      channelsByServer = { 1: { channels: next, categories: [] } };
      renderer.flush();
    },
    config(next) {
      server = { ...server, config: JSON.stringify(next) };
      renderer.flush();
    },
    switchAccount() {
      session = { ...session, user: { id: 20 }, instanceUrl: "https://two.example" };
      renderer.flush();
    },
    async settle() {
      await tick();
      renderer.flush();
    },
  };
}

test("native welcome settings select one local text channel, save through shared data, and disable explicitly", async (t) => {
  const app = settings(t, {
    channels: [
      ...textChannels,
      channel(5, "Voice", sdk.ChannelType.SERVER_VOICE),
      channel(6, "Elsewhere", sdk.ChannelType.SERVER_TEXT, 2),
    ],
  });
  assert.deepEqual(
    app.rows().map((row) => row.label),
    ["Disabled", "#welcome", "#lobby"],
  );
  assert.equal(app.find("title", "Save server").disabled, true);
  app.find("label", "#lobby").onPress();
  app.renderer.flush();
  assert.deepEqual(
    app
      .rows()
      .filter((row) => row.value === "Selected")
      .map((row) => row.label),
    ["#lobby"],
  );
  app.find("title", "Save server").onPress();
  await app.settle();
  assert.deepEqual(app.saves, [[1, { welcomeChannelId: 4 }]]);
  assert.equal(app.find("title", "Save server").disabled, true);
  app
    .rows()
    .find((row) => row.label === "Disabled")
    .onPress();
  app.renderer.flush();
  app.find("title", "Save server").onPress();
  await app.settle();
  assert.deepEqual(app.saves[1], [1, { welcomeChannelId: null }]);
});

test("unavailable stored destinations survive unrelated edits and can be cleared deliberately", async (t) => {
  const app = settings(t, { welcomeChannelId: 99 });
  assert.equal(app.find("label", "Unavailable channel").value, "Selected");
  app.find("label", "Server name").onChangeText("New community");
  app.renderer.flush();
  app.find("title", "Save server").onPress();
  await app.settle();
  assert.deepEqual(app.saves, [[1, { name: "New community" }]]);
  assert.equal(app.find("label", "Unavailable channel").value, "Selected");
  app
    .rows()
    .find((row) => row.label === "Disabled")
    .onPress();
  app.renderer.flush();
  app.find("title", "Save server").onPress();
  await app.settle();
  assert.deepEqual(app.saves[1], [1, { welcomeChannelId: null }]);
});

test("a newly chosen destination removed before Save cannot be submitted", (t) => {
  const app = settings(t);
  app.find("label", "#welcome").onPress();
  app.renderer.flush();
  app.channels([channel(4, "lobby")]);
  assert.equal(app.find("title", "Save server").disabled, true);
  app.find("title", "Save server").onPress();
  assert.deepEqual(app.saves, []);
});

test("channel-only managers cannot change welcome settings", (t) => {
  const app = settings(t, { manage: false });
  assert.equal(app.find("title", "Save server"), undefined);
  assert.equal(app.find("label", "#welcome"), undefined);
  assert.ok(app.find("label", "welcome"), "channel management remains available");
});

test("channel choices load once, and unrelated renders cannot cause a retry loop", async (t) => {
  const app = settings(t, { loaded: false });
  await app.settle();
  app.find("label", "Server name").onChangeText("New name");
  app.renderer.flush();
  await app.settle();
  assert.equal(app.loadServerChannels.mock.calls.length, 1);
  assert.equal(app.find("title", "Save server").disabled, true);
  assert.equal(app.rows().find((row) => row.label === "Disabled").onPress, undefined);
  assert.ok(app.find("title", "Reload channels"), "failed loads remain recoverable without reopening settings");
  app.find("title", "Reload channels").onPress();
  await app.settle();
  assert.equal(app.loadServerChannels.mock.calls.length, 2);
  app.channels(textChannels);
  assert.equal(app.find("title", "Save server").disabled, false);
});

test("failed saves retain the selected channel and changes from another session do not erase a draft", async (t) => {
  const app = settings(t, {
    save: async () => {
      throw new Error("Offline");
    },
  });
  app.find("label", "#welcome").onPress();
  app.renderer.flush();
  app.config({ welcomeChannelId: 4, afkTimeoutSeconds: 60 });
  assert.equal(app.find("label", "#welcome").value, "Selected");
  app.find("title", "Save server").onPress();
  await app.settle();
  assert.deepEqual(app.saves, [[1, { welcomeChannelId: 3 }]]);
  assert.equal(app.find("label", "#welcome").value, "Selected");
  assert.equal(app.find("title", "Save server").disabled, false);
  assert.equal(app.alerts[0][0], "Couldn't save the server");
});

test("a save completed after the account changes never reports success on the new account", async (t) => {
  let finish;
  const app = settings(t, {
    save: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  app.find("label", "#welcome").onPress();
  app.renderer.flush();
  app.find("title", "Save server").onPress();
  app.switchAccount();
  finish({ id: 1, name: "Old server", config: JSON.stringify({ welcomeChannelId: 3 }) });
  await app.settle();
  assert.deepEqual(app.alerts, []);
});

function messageItem(t, message, handlers = {}) {
  let MessageItem;
  const displayName = t.mock.fn(() => "Alice");
  const findUser = t.mock.fn(() => ({ id: 10 }));
  const props = {
    message: { id: 1, createdBy: null, author: null, createdAt: "2026-10-31T12:00:00Z", ...message },
    serverId: 1,
    startsGroup: true,
    showDay: true,
    showNew: true,
    highlighted: true,
    onActions() {
      assert.fail("System events have no message action menu");
    },
    onSwipeReply() {
      assert.fail("System events cannot be replied to");
    },
    ...handlers,
  };
  const renderer = createHookRenderer(() => MessageItem(props));
  const react = {
    ...renderer.react,
    memo: (component) => component,
    useMemo: (factory, deps) => renderer.react.useCallback(factory, deps)(),
  };
  const modules = {
    react,
    "react-native": { Alert: {}, Image: "Image", Pressable: "Pressable", View: "View" },
    "../contexts/DataContext": { useData: () => ({ displayName, findUser }) },
    "../contexts/SessionContext": { useSession: () => ({ user: { id: 10 } }) },
    // only the look of a row still being sent is named, for the test that asks after it
    "../contexts/ThemeContext": {
      makeStyles: () => () => ({ pending: "pending" }),
      useTheme: () => ({ colors: {} }),
    },
    "../contexts/UserProfileContext": { useUserProfile: () => ({}) },
    "../hooks/useMentionLabel": { useMentionLabel: () => () => "@Alice" },
    "../hooks/useCustomEmoji": { useCustomEmoji: () => ({ byName: new Map() }) },
    "../lib/format": { formatDay: () => "Today", formatTime: () => "12:00" },
    "../lib/links": {},
    "../lib/media": {
      isImageMedia: (media) => media.extension === "png",
      isVideoMedia: () => false,
      isAudioMedia: (media) => media.extension === "mp3",
    },
    "../lib/messageContent": { contentRuns, previewText, splitContent },
    "../lib/messageRows": messageRows,
    "../theme": {},
    "./AttachmentImage": { AttachmentImage: "AttachmentImage" },
    "./AttachmentFile": { AttachmentFile: "AttachmentFile" },
    "./AttachmentVideo": { AttachmentVideo: "AttachmentVideo" },
    "./Avatar": { Avatar: "Avatar" },
    "./BotBadge": { BotBadge: "BotBadge" },
    "./CodeBlock": { CodeBlock: "CodeBlock" },
    "./DeliveryMark": { DeliveryMark: "DeliveryMark" },
    "./MediaImage": { MediaImage: "MediaImage" },
    "./Icon": { Icon: "Icon" },
    "./MessageGif": { MessageGif: "MessageGif" },
    "./LocationPreview": { LocationPreview: "LocationPreview" },
    "./SwipeToReply": { SwipeToReply: "SwipeToReply" },
    "./Text": { Text: "Text" },
    "./UserPressable": { UserPressable: "UserPressable" },
    "./ServerInviteCard": { ServerInviteCard: "ServerInviteCard" },
  };
  ({ MessageItem } = evaluate("../src/components/MessageItem.tsx", modules));
  renderer.flush();
  t.after(() => renderer.unmount());
  return { renderer, displayName, findUser };
}

test("directed server invites render an actionable card rather than their notification fallback", (t) => {
  const invite = { id: 701, serverId: 72, status: "pending", inviterId: 2, inviteeId: 10 };
  const { renderer } = messageItem(t, { createdBy: 2, content: "Invited you to join Remote lounge", invite });
  const nodes = visit(renderer.tree);
  assert.equal(nodes.find((node) => node.type === "ServerInviteCard")?.props.invite, invite);
  assert.equal(
    nodes.some((node) => node.type === "Text" && node.props.children.includes("Invited you to join Remote lounge")),
    false,
  );
});

test("native welcome messages resolve the new member mention and expose no person or message actions", (t) => {
  const app = messageItem(t, { systemType: "member_joined", content: "Welcome <@user:10> to Community!" });
  const nodes = visit(app.renderer.tree);
  assert.ok(nodes.some((node) => node.type === "Text" && node.props.children.includes("Welcome @Alice to Community!")));
  assert.ok(nodes.some((node) => node.type === "Text" && node.props.children.includes("Member joined")));
  // the web's mark for someone joining, and a calendar for an event reminder
  assert.ok(nodes.some((node) => node.type === "Icon" && node.props.name === "user-plus"));
  const reminder = visit(
    messageItem(t, { systemType: "calendar_event_reminder", content: "Game night starts in 15 minutes" }).renderer.tree,
  );
  assert.ok(reminder.some((node) => node.type === "Icon" && node.props.name === "calendar-days"));
  assert.equal(
    reminder.some((node) => node.type === "Icon" && node.props.name === "user-plus"),
    false,
  );
  assert.equal(
    nodes.some((node) => ["UserPressable", "Avatar", "SwipeToReply", "Pressable"].includes(node.type)),
    false,
  );
  assert.equal(app.displayName.mock.calls.length, 0);
  assert.equal(app.findUser.mock.calls.length, 0);
});

test("ordinary messages from deleted users retain their text and attachments without becoming welcome events", (t) => {
  const app = messageItem(t, {
    content: "Existing message",
    media: [{ url: "/old.png", extension: "png", filename: "old.png" }],
  });
  const nodes = visit(app.renderer.tree);
  assert.ok(nodes.some((node) => node.type === "Text" && node.props.children.includes("Deleted user")));
  assert.ok(nodes.some((node) => node.type === "Text" && node.props.children.includes("Existing message")));
  assert.ok(nodes.some((node) => node.type === "AttachmentImage" && node.props.media.url === "/old.png"));
  assert.equal(
    nodes.some((node) => node.type === "Text" && node.props.children.includes("Member joined")),
    false,
  );
  assert.equal(
    nodes.some((node) => node.type === "Icon" && node.props.name === "users"),
    false,
  );
  assert.equal(
    nodes.some((node) => node.type === "UserPressable"),
    false,
  );
  assert.equal(app.displayName.mock.calls.length, 0);
  assert.equal(app.findUser.mock.calls.length, 0);
});

test("a message our instance holds for another says what it waits for, and a hold anywhere on it calls it off", (t) => {
  const held = { guid: "one.example:message:g1", nonce: "n1", domain: "xn--bdk.example", state: "queued" };
  const message = {
    id: -5,
    createdBy: 10,
    author: { id: 10, username: "alice" },
    content: "hello",
    isPending: true,
    queued: held,
    media: [{ url: "/old.png", extension: "png", filename: "old.png" }],
  };
  const calls = [];
  const handlers = {
    onActions: () => calls.push("actions"),
    onRetry: (target) => calls.push(["retry", target.id]),
    onDiscard: (target) => calls.push(["discard", target.id]),
  };
  const says = (nodes, text) => nodes.some((node) => node.type === "Text" && node.props.children.includes(text));
  const rowOf = (nodes) => nodes.find((node) => node.type === "Pressable" && node.props.delayLongPress);

  const waiting = visit(messageItem(t, message, handlers).renderer.tree);
  assert.ok(says(waiting, "Waiting for ツ.example · hold to cancel"), "it names the instance as people read it");
  assert.equal(says(waiting, "Sending…"), false);
  assert.equal(rowOf(waiting).props.onPress, undefined, "there is nothing to retry while it waits");
  rowOf(waiting).props.onLongPress();
  waiting.find((node) => node.type === "AttachmentImage").props.onLongPress();
  assert.deepEqual(calls, [
    ["discard", -5],
    ["discard", -5],
  ]);

  const gaveUp = { ...held, state: "failed", message: "That instance couldn't be reached." };
  const failed = visit(
    messageItem(t, { ...message, isPending: false, isFailed: true, queued: gaveUp }, handlers).renderer.tree,
  );
  assert.ok(says(failed, "Not sent: That instance couldn't be reached. · tap to retry, hold to discard"));
  rowOf(failed).props.onPress();
  rowOf(failed).props.onLongPress();
  assert.deepEqual(calls.slice(2), [
    ["retry", -5],
    ["discard", -5],
  ]);

  // one still on its way to our own server is neither: a hold does nothing until it has an answer
  const sending = visit(messageItem(t, { ...message, queued: undefined }, handlers).renderer.tree);
  assert.ok(says(sending, "Sending…"));
  assert.equal(rowOf(sending).props.onLongPress, undefined);
});

test("a sent file opens when pressed; one not sent yet is only on this phone, so a press fetches nothing", (t) => {
  const opened = [];
  const report = { guid: "r1", url: "/api/v1/media/message_attachment/r1", extension: "pdf", filename: "report.pdf" };
  const handlers = {
    onActions() {},
    onDiscard() {},
    onOpenFile: (media) => opened.push(media.guid),
  };
  const fileOf = (message) =>
    visit(
      messageItem(
        t,
        { author: { id: 10, username: "alice" }, createdBy: 10, content: "", media: [report], ...message },
        handlers,
      ).renderer.tree,
    ).find((node) => node.type === "AttachmentFile");

  const sent = fileOf({});
  assert.equal(sent.props.kind, "file");
  sent.props.onOpen();
  assert.deepEqual(opened, ["r1"]);
  assert.equal(fileOf({ isPending: true }).props.onOpen, undefined);
  assert.equal(fileOf({ isFailed: true }).props.onOpen, undefined);
  // audio plays from wherever it is
  assert.equal(
    typeof fileOf({ isPending: true, media: [{ ...report, extension: "mp3", filename: "a.mp3" }] }).props.onOpen,
    "function",
  );
});

// ---- where a message stands at other instances ----

const { deliveries } = deliveryStore;
const heard = (domain, state, at, kind = "message", id = 900) => ({ kind, id, domain, state, at });

test("a message's mark sits at the right of what was said, above its reactions, whatever the message holds", (t) => {
  const delivery = [heard("far.example", "delivered", 1, "message", 55)];
  const message = {
    id: 55,
    createdBy: 10,
    author: { id: 10, username: "alice" },
    content: "hello",
    media: [{ url: "/old.png", extension: "png", filename: "old.png" }],
    reactions: [{ emojiKey: "ok", emoji: "ok", count: 1, users: [] }],
    delivery,
  };
  const nodes = visit(messageItem(t, message, { onActions() {} }).renderer.tree);
  const mark = nodes.find((node) => node.type === "DeliveryMark");
  assert.deepEqual(
    { kind: mark.props.kind, id: mark.props.id, loaded: mark.props.loaded, queued: mark.props.queued },
    { kind: "message", id: 55, loaded: delivery, queued: undefined },
  );
  // one row: what was said, then the mark
  const row = nodes.find((node) => node.props?.children?.includes(mark));
  assert.equal(row.type, "View");
  assert.equal(row.props.children.at(-1), mark, "the mark is the row's last, so its right edge");
  const [said] = row.props.children;
  const inSaid = visit(said);
  assert.ok(inSaid.some((node) => node.type === "Text" && node.props.children.includes("hello")));
  assert.ok(inSaid.some((node) => node.type === "AttachmentImage"));
  // reactions and the row's own status line are under it, not squeezed beside the mark
  assert.equal(
    visit(row).some((node) => node.props?.accessibilityLabel === "ok, 1"),
    false,
  );
  assert.ok(nodes.some((node) => node.props?.accessibilityLabel === "ok, 1"));

  // a message our instance still holds says so through the same mark
  const queued = { guid: "one.example:message:g1", nonce: "n1", domain: "far.example", state: "queued" };
  const held = visit(
    messageItem(t, { ...message, id: -5, isPending: true, delivery: undefined, queued }).renderer.tree,
  );
  assert.equal(held.find((node) => node.type === "DeliveryMark").props.queued, queued);
});

test("a message reads as sending only until our instance has it, then its mark says where it stands elsewhere", (t) => {
  const calls = [];
  const handlers = { onActions: (target) => calls.push(["actions", target.id]) };
  const message = { id: 56, createdBy: 10, author: { id: 10, username: "alice" }, content: "hello" };
  const isText = (node, text) => node?.type === "Text" && node.props.children.includes(text);
  const says = (nodes, text) => nodes.some((node) => isText(node, text));
  const rowOf = (nodes) => nodes.find((node) => node.type === "Pressable" && node.props.delayLongPress);
  const dimmed = (nodes) => rowOf(nodes).props.style({ pressed: false }).includes("pending");
  const shown = (extra, props) =>
    visit(messageItem(t, { ...message, ...extra }, { ...handlers, ...props }).renderer.tree);
  // the line of a header that holds its time
  const timeLine = (nodes) => nodes.find((node) => node.props?.children?.some((child) => isText(child, "12:00")));

  // not yet taken by ours: dimmed, and it says so once, beside its time
  const unanswered = shown({ id: -7, isPending: true });
  assert.ok(dimmed(unanswered));
  assert.equal(unanswered.filter((node) => isText(node, "Sending…")).length, 1);
  assert.ok(timeLine(unanswered).props.children.some((child) => isText(child, "Sending…")));

  // ours has it, though another instance hasn't yet: sent to look at, its mark saying the rest
  const delivery = [heard("far.example", "pending", 1, "message", 56)];
  const onItsWay = shown({ delivery });
  assert.equal(dimmed(onItsWay), false);
  assert.equal(says(onItsWay, "Sending…"), false);
  assert.equal(onItsWay.find((node) => node.type === "DeliveryMark").props.loaded, delivery);
  rowOf(onItsWay).props.onLongPress();
  assert.deepEqual(calls, [["actions", 56]]);

  // a header says so for one under it that ours hasn't taken yet, but not for one ours holds for another
  const under = { ...message, id: -8, isPending: true };
  assert.ok(timeLine(shown({}, { run: [message, under] })).props.children.some((child) => isText(child, "Sending…")));
  const held = { ...message, id: -6, isPending: true, queued: { domain: "far.example", nonce: "n", state: "queued" } };
  assert.equal(says(shown({}, { run: [message, held] }), "Sending…"), false);
  // and one under a header says nothing of its own, only dims
  const grouped = shown({ id: -8, isPending: true }, { startsGroup: false });
  assert.ok(dimmed(grouped));
  assert.equal(says(grouped, "Sending…"), false);
});

function deliveryMark(t) {
  deliveries.reset();
  t.after(() => deliveries.reset());
  const alerts = [];
  const createElement = (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } });
  const { DeliveryMark } = evaluate("../src/components/DeliveryMark.tsx", {
    react: { __esModule: true, default: { createElement } },
    "react-native": { Alert: { alert: (...said) => alerts.push(said) }, Pressable: "Pressable" },
    "../contexts/ThemeContext": { useTheme: () => ({ colors: { danger: "danger", joined: "joined", text: "text" } }) },
    // what the hook reads, without React's subscription
    "../hooks/useDelivery": { useDelivery: (kind, id) => deliveries.get(kind, id) },
    "../lib/deliveries": deliveryStore,
    "../lib/format": { formatTime: (at) => `time ${at}` },
    "../theme": { alpha: (color, amount) => `${color}/${amount}` },
    "./Icon": { Icon: "Icon" },
  });
  const shown = (props) => {
    const mark = DeliveryMark(props);
    if (!mark) return null;
    const [icon] = mark.props.children;
    return {
      label: mark.props.accessibilityLabel,
      glyph: icon.props.name,
      color: icon.props.color,
      tap: mark.props.onPress,
    };
  };
  return { shown, alerts };
}

test("a mark shows a clock on the way, a tick once taken and a warning when not, and a tap says where it stands", (t) => {
  const { shown, alerts } = deliveryMark(t);
  const look = (props) => {
    const mark = shown(props);
    return mark && [mark.label, mark.glyph, mark.color];
  };
  const message = { kind: "message", id: 900 };
  assert.equal(shown(message), null, "what went to no other instance has no mark");

  const loaded = [heard("far.example", "pending", 1), heard("xn--bdk.example", "delivered", 1)];
  assert.deepEqual(look({ ...message, loaded }), ["Sending", "clock", "text/0.45"]);

  // what the server says of it since, heard by every row that draws it
  let told = 0;
  const off = deliveries.subscribe(() => told++);
  deliveries.heard(heard("far.example", "delivered", 3));
  assert.deepEqual(look({ ...message, loaded }), ["Delivered", "check-check", "joined/0.7"]);
  // an earlier word of it arriving late does not take that back
  deliveries.heard(heard("far.example", "retrying", 2));
  assert.deepEqual(look({ ...message, loaded }), ["Delivered", "check-check", "joined/0.7"]);
  assert.equal(told, 1);
  // nor does word of another message, or of a friend request with the same id
  deliveries.heard(heard("far.example", "failed", 4, "message", 901));
  deliveries.heard(heard("far.example", "failed", 4, "friendship"));
  assert.deepEqual(look({ ...message, loaded }), ["Delivered", "check-check", "joined/0.7"]);
  assert.deepEqual(look({ kind: "friendship", id: 900 }), ["Not delivered", "triangle-alert", "danger"]);

  // one instance refusing it is what shows, and a tap says which
  deliveries.heard(heard("xn--bdk.example", "failed", 5));
  const refused = shown({ ...message, loaded });
  assert.deepEqual([refused.label, refused.glyph, refused.color], ["Not delivered", "triangle-alert", "danger"]);
  refused.tap();
  assert.deepEqual(alerts, [["Not delivered", "Delivered to far.example\nNot delivered to ツ.example"]]);

  // another account starts from what its own items carry
  deliveries.reset();
  off();
  assert.deepEqual(look({ ...message, loaded }), ["Sending", "clock", "text/0.45"]);
  assert.equal(shown({ kind: "friendship", id: 900 }), null);
});

test("the mark of a message our instance still holds says what it waits for, and why it was given up on", (t) => {
  const { shown, alerts } = deliveryMark(t);
  const queued = { guid: "g1", nonce: "n1", domain: "far.example", state: "queued", expiresAt: 4 };
  const waiting = shown({ kind: "message", id: -5, queued });
  assert.deepEqual([waiting.label, waiting.glyph, waiting.color], ["Waiting to send", "clock", "text/0.45"]);
  waiting.tap();
  const gaveUp = shown({ kind: "message", id: -5, queued: { ...queued, state: "failed", message: "Out of reach." } });
  assert.deepEqual([gaveUp.label, gaveUp.glyph, gaveUp.color], ["Not sent", "triangle-alert", "danger"]);
  gaveUp.tap();
  assert.deepEqual(alerts, [
    [
      "Waiting to send",
      "Waiting for far.example, which can't be reached. It is sent as soon as it answers, and kept until time 4.",
    ],
    ["Not sent", "Not sent to far.example: Out of reach."],
  ]);
});

test("the app hears what became of what this account sent, and forgets it for another account", (t) => {
  deliveries.reset();
  t.after(() => deliveries.reset());
  const listeners = new Map();
  const socket = {
    on(event, handler) {
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
  };
  let session = { user: { id: 10 }, instanceUrl: "https://one.example", status: "signedIn" };
  let DeliveryBridge;
  const renderer = createHookRenderer(() => DeliveryBridge());
  ({ DeliveryBridge } = evaluate("../src/components/DeliveryBridge.tsx", {
    react: renderer.react,
    "@refract-chat/sdk": sdk,
    "../contexts/SessionContext": { useSession: () => session },
    "../contexts/SocketContext": { useSocket: () => ({ socket }) },
    "../lib/deliveries": deliveryStore,
  }));
  assert.equal(renderer.flush(), null, "it draws nothing");
  const event = sdk.SocketEventType.FEDERATION_DELIVERY_UPDATED;
  listeners.get(event)(heard("far.example", "delivered", 1));
  assert.equal(deliveries.get("message", 900)["far.example"].state, "delivered");
  // nothing usable in it: nothing kept
  listeners.get(event)({ kind: "message", id: 901 });
  listeners.get(event)(undefined);
  assert.equal(deliveries.get("message", 901), undefined);

  // the same account rendering again keeps what it heard
  renderer.flush();
  assert.ok(deliveries.get("message", 900));
  session = { ...session, user: { id: 11 } };
  renderer.flush();
  assert.equal(deliveries.get("message", 900), undefined);

  renderer.unmount();
  assert.equal(listeners.has(event), false, "it stops listening when it goes");
});
