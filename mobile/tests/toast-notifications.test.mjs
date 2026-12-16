import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { SocketEventType } from "@refract-chat/sdk";
import { privateChannelName } from "../src/lib/format.ts";
import { shouldDismissToast } from "../src/lib/toastGesture.ts";
import { encryptedPayloadOf, isEventPush, parsePushTarget, pushTargetMatchesSession } from "../src/lib/pushTarget.ts";

function hooks() {
  let index = 0;
  const slots = [];
  const effects = [];
  const pending = [];
  const createElement = (type, props, ...children) => ({ type, props: { ...props, children } });
  const react = {
    __esModule: true,
    default: { createElement },
    createContext: () => ({ Provider: "Provider" }),
    useRef: (value) => (slots[index++] ??= { current: value }),
    useState: (initial) => {
      const slot = index++;
      if (!(slot in slots)) slots[slot] = initial;
      return [slots[slot], (next) => (slots[slot] = typeof next === "function" ? next(slots[slot]) : next)];
    },
    useCallback: (value) => value,
    useMemo: (make) => make(),
    useEffect: (effect, deps) => {
      const slot = index++;
      const previous = effects[slot];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        pending.push(() => {
          previous?.cleanup?.();
          effects[slot] = { deps, cleanup: effect() };
        });
      }
    },
  };
  // Keep callback identity stable as React does, so subscription effects aren't reset on every render.
  react.useMemo = (make, deps) => {
    const slot = index++;
    const previous = slots[slot];
    if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i])))
      slots[slot] = { deps, value: make() };
    return slots[slot].value;
  };
  react.useCallback = (value, deps) => react.useMemo(() => value, deps);
  return {
    react,
    render(component, props = {}) {
      index = 0;
      const result = component(props);
      pending.splice(0).forEach((run) => run());
      return result;
    },
    close() {
      effects.forEach((effect) => effect?.cleanup?.());
    },
  };
}

function loadModule(relative, dependencies) {
  const source = new URL(relative, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  });
  const exports = {};
  runInThisContext(`(function(require, exports) { ${outputText}\n})`, { filename: source.pathname })((name) => {
    assert.ok(name in dependencies, `Unexpected dependency: ${name}`);
    return dependencies[name];
  }, exports);
  return exports;
}

test("notification swipes work left, right and up while taps and downward drags stay open", () => {
  const gesture = (dx, dy, vx = 0, vy = 0) => shouldDismissToast({ dx, dy, vx, vy });
  assert.equal(gesture(80, 0), true);
  assert.equal(gesture(-80, 0), true);
  assert.equal(gesture(0, -50), true);
  assert.equal(gesture(20, 0, 0.8), true);
  assert.equal(gesture(0, -20, 0, -0.8), true);
  assert.equal(gesture(4, 4, 0.9), false);
  assert.equal(gesture(0, 90, 0, 1), false);
});

test("the toast X and swipe dismiss without opening its destination; tapping its body opens it", () => {
  const provider = hooks();
  const card = hooks();
  let active = provider;
  let opened = 0;
  let dismissed = 0;
  const valueXY = class {
    setValue() {}
    getTranslateTransform() {
      return [];
    }
  };
  const react = Object.fromEntries(
    Object.keys(provider.react).map((key) => [
      key,
      typeof provider.react[key] === "function" ? (...args) => active.react[key](...args) : provider.react[key],
    ]),
  );
  const { ToastProvider } = loadModule("../src/contexts/ToastContext.tsx", {
    react,
    "react-native": {
      View: "View",
      Pressable: "Pressable",
      AppState: { addEventListener: () => ({ remove() {} }) },
      Animated: { View: "AnimatedView", ValueXY: valueXY, spring: () => ({ start() {} }) },
      PanResponder: { create: (handlers) => ({ panHandlers: handlers }) },
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0 }) },
    "../components/Icon": { Icon: "Icon" },
    "../components/Text": { Text: "Text" },
    "../lib/toastGesture": { shouldDismissToast },
    "./SessionContext": { useSession: () => ({ user: { id: 1 }, instanceUrl: "test" }) },
    "./PreferencesContext": { usePreferences: () => ({ preferences: {} }) },
    "./ThemeContext": { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) },
  });
  let element = provider.render(ToastProvider);
  element.props.value.show({ id: "one", title: "Message", description: "Hello", onPress: () => opened++ });
  element = provider.render(ToastProvider);
  const child = element.props.children[1].props.children[0];
  active = card;
  const banner = card.render(child.type, { ...child.props, onDismiss: () => dismissed++ });
  const [body, close] = banner.props.children;
  assert.equal(close.props.accessibilityLabel, "Dismiss notification");
  close.props.onPress();
  assert.equal(dismissed, 1);
  assert.equal(opened, 0);
  banner.props.onPanResponderRelease(null, { dx: -80, dy: 0, vx: 0, vy: 0 });
  assert.equal(dismissed, 2);
  assert.equal(opened, 0);
  body.props.onPress();
  assert.equal(dismissed, 3);
  assert.equal(opened, 1);
  card.close();
  provider.close();
});

test("activity banners announce new sessions only in the current voice channel and discard stale loads", async () => {
  const runtime = hooks();
  const listeners = new Map();
  const shown = [];
  const dismissed = [];
  let resolveLoad;
  const call = { channelId: 10, status: "connected" };
  const preferences = {};
  const socket = {
    on: (event, fn) => {
      listeners.set(event, fn);
      return () => listeners.delete(event);
    },
  };
  const { ActivityProvider } = loadModule("../src/contexts/ActivityContext.tsx", {
    react: runtime.react,
    "react-native": { AppState: { currentState: "active" } },
    "@refract-chat/sdk": {
      SocketEventType,
      api: {
        activity: {
          getSession: () =>
            new Promise((resolve) => {
              resolveLoad = resolve;
            }),
        },
      },
    },
    "../lib/pushNotifications": { areNotificationsSuppressed: () => false },
    "../navigation/ref": { navigationRef: { isReady: () => false } },
    "./CallContext": { useCall: () => call },
    "./DataContext": {
      useData: () => ({ displayName: () => "Alice", findChannel: () => ({ name: "General", serverId: 2 }) }),
    },
    "./PreferencesContext": { usePreferences: () => ({ preferences }) },
    "./SessionContext": { useSession: () => ({ user: { id: 1 }, instanceUrl: "test" }) },
    "./SocketContext": { useSocket: () => ({ socket }) },
    "./ToastContext": { useToast: () => ({ show: shown.push.bind(shown), dismiss: dismissed.push.bind(dismissed) }) },
  });
  runtime.render(ActivityProvider);
  const emit = (session, channelId = 10) =>
    listeners.get(SocketEventType.ACTIVITY_SESSION_UPDATED)({ channelId, session });
  const session = {
    id: "game",
    channelId: 10,
    startedBy: 2,
    startedAt: Date.now(),
    activity: { name: "Chess" },
    participantIds: [2],
  };
  emit(session, 11);
  assert.equal(shown.length, 0);
  // Establish a baseline; joining an existing activity doesn't count as its start.
  emit({ ...session, id: "already-running", startedAt: 1 });
  assert.equal(shown.length, 0);
  emit(null);
  emit(session);
  assert.equal(shown.length, 1);
  assert.match(shown[0].description, /Alice started/);
  emit({ ...session, participantIds: [2, 3] });
  assert.equal(shown.length, 1, "participant changes must not repeat the started banner");
  resolveLoad({ session: null });
  await new Promise((resolve) => setImmediate(resolve));
  // Replaying the same session after the old GET settles still must not notify again.
  emit(session);
  assert.equal(shown.length, 1);
  emit(null);
  assert.ok(dismissed.includes("activity:game"));
  preferences.enableToastNotifications = false;
  emit({ ...session, id: "muted" });
  assert.equal(shown.length, 1);
  listeners.get(SocketEventType.CHANNEL_ROOM_FINISHED)({ channelId: 10 });
  assert.ok(dismissed.includes("activity:muted"));
  runtime.close();
});

test("a private conversation left with the signed-in member is called Just You", () => {
  assert.equal(privateChannelName({ members: [{ userId: 1 }] }, 1), "Just You");
  assert.equal(
    privateChannelName({ members: [{ userId: 1 }, { userId: 2, user: { username: "Alice" } }] }, 1),
    "Alice",
  );
});

test("native push banners suppress only exact recent socket alerts and preserve unmatched pushes after reconnect", async () => {
  let handler;
  const appState = { currentState: "active" };
  const socket = { isConnected: true };
  const notifications = {
    setNotificationHandler: (value) => {
      handler = value;
    },
  };
  const module = loadModule("../src/lib/pushNotifications.ts", {
    "react-native": { AppState: appState, Platform: { OS: "android" } },
    expo: { requireOptionalNativeModule: () => ({}) },
    "expo-constants": {
      default: { executionEnvironment: "standalone" },
      ExecutionEnvironment: { StoreClient: "storeClient" },
    },
    "expo-device": { isDevice: true },
    "expo-notifications": notifications,
    "@refract-chat/sdk": { socketManager: socket },
    "./applicationId": { applicationId: "chat.refract" },
    "./instance": {},
    "./pushCategories": {},
    "./pushTarget": { encryptedPayloadOf, isEventPush, parsePushTarget, pushTargetMatchesSession },
    "./storage": {},
    "../../modules/message-notifications": { clearMessageNotifications() {} },
  });
  const session = { instanceUrl: "https://chat.example.test", userId: 1, token: "test" };
  module.beginPushSession(session);
  await module.getPushNotifications();
  const receive = (type = "message", messageId = 1) =>
    handler.handleNotification({
      request: {
        content: {
          data: {
            type,
            instanceUrl: "https://chat.example.test",
            userId: 1,
            channelId: 10,
            serverId: null,
            messageId,
          },
        },
      },
    });
  assert.equal((await receive()).shouldShowBanner, true, "connected sockets may not have seen this event");
  module.markForegroundMessageNotice(1, { ...session, userId: 2 });
  assert.equal((await receive()).shouldShowBanner, true, "another account's alert must not suppress this push");
  module.markForegroundMessageNotice(1, { ...session, instanceUrl: "https://other.example.test" });
  assert.equal((await receive()).shouldShowBanner, true, "another instance's alert must not suppress this push");
  module.markForegroundMessageNotice(1, session);
  assert.equal((await receive()).shouldShowBanner, false);
  assert.equal((await receive()).shouldPlaySound, false);
  assert.equal((await receive()).shouldShowList, true);
  assert.equal((await receive("message", 2)).shouldShowBanner, true, "a different message still alerts");
  assert.equal((await receive("incoming_call")).shouldShowBanner, true);
  // an invitation or reminder the open app has just told of stays silent, each by its own id
  const about = (type, id) =>
    handler.handleNotification({
      request: {
        content: {
          data: {
            type,
            instanceUrl: "https://chat.example.test",
            userId: 1,
            serverId: 3,
            eventId: 9,
            ...(type === "event_invitation" ? { invitationId: id } : { reminderId: id }),
          },
        },
      },
    });
  assert.equal((await about("event_invitation", 12)).shouldShowBanner, true);
  module.markForegroundEventNotice("event_invitation", 12, { ...session, userId: 2 });
  assert.equal((await about("event_invitation", 12)).shouldShowBanner, true, "another account's alert");
  module.markForegroundEventNotice("event_invitation", 12, session);
  assert.deepEqual(
    [
      (await about("event_invitation", 12)).shouldShowBanner,
      (await about("event_invitation", 12)).shouldPlaySound,
      (await about("event_invitation", 12)).shouldShowList,
    ],
    [false, false, true],
  );
  assert.equal((await about("event_invitation", 13)).shouldShowBanner, true, "a different invitation still alerts");
  assert.equal(
    (await about("event_reminder", 12)).shouldShowBanner,
    true,
    "a reminder with the same number is another thing",
  );
  module.markForegroundEventNotice("event_reminder", 12, session);
  assert.equal((await about("event_reminder", 12)).shouldShowBanner, false);
  socket.isConnected = false;
  assert.equal((await receive()).shouldShowBanner, false, "disconnecting doesn't repeat an already shown alert");
  socket.isConnected = true;
  appState.currentState = "background";
  assert.equal((await receive()).shouldShowBanner, true);
  appState.currentState = "active";
  module.beginPushSession(session);
  assert.equal((await receive()).shouldShowBanner, true, "a new session clears old receipts");
  module.markForegroundMessageNotice(1, session);
  for (let messageId = 2; messageId <= 130; messageId++) module.markForegroundMessageNotice(messageId, session);
  assert.equal((await receive()).shouldShowBanner, true, "receipts are bounded for a long-running app");
  assert.equal((await receive("message", 130)).shouldShowBanner, false);
  module.setPushSuppressed(true);
  assert.equal((await receive()).shouldShowBanner, false);
});
