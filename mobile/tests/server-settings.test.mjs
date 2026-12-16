import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";
import * as sdk from "@refract-chat/sdk";
import { serverPermissions } from "@refract-chat/sdk";
import * as calendar from "../src/lib/calendar.ts";
import {
  calendarInbox,
  currentInvitations,
  invitationFor,
  invitationsAwaitingAnswer,
} from "../src/lib/calendarInbox.ts";
import {
  attendanceSummary,
  calendarCardWindow,
  eventTiming,
  formatDateValue,
  formatEventHours,
  formatEventWhen,
  serverHasCalendar,
  timeValue,
} from "../src/lib/calendar.ts";
import { createHookRenderer } from "./helpers/native-hooks.mjs";
import {
  canChangeServerSetting,
  canChangeChannelRoleAccess,
  canOpenChannelSettings,
  canOpenServerSettings,
  roleAlwaysSeesChannels,
  settingInteger,
} from "../src/lib/serverSettings.ts";

const actor = { id: 10, instanceRole: "MEMBER" };
const role = (...grants) => ({
  serverPermissionMask: grants.reduce((mask, permission) => mask | serverPermissions[permission], 0n).toString(16),
});
const server = (...roles) => ({ id: 1, createdBy: 1, members: [{ userId: 10, roles }] });

test("settings fail closed for missing membership and malformed masks, and for an admin here in a copy", () => {
  for (const space of [undefined, { ...server(), members: [] }, server({ serverPermissionMask: "invalid" })]) {
    assert.equal(canChangeServerSetting(space, actor, "manage_server"), false);
    assert.equal(canOpenChannelSettings(space, actor), false);
  }
  assert.equal(canOpenServerSettings(server(role("server_admin")), null), false);
  assert.equal(
    canChangeServerSetting({ ...server(), members: [] }, { ...actor, instanceRole: "ADMIN" }, "manage_server"),
    false,
  );
  assert.equal(
    canChangeServerSetting(
      { ...server(), instance: "another.example" },
      { ...actor, instanceRole: "ADMIN" },
      "manage_server",
    ),
    false,
  );
});

test("a copy of another instance's server goes by the roles its owner gave, which is where changes are passed", () => {
  const copy = (...roles) => ({ ...server(...roles), instance: "another.example" });
  assert.equal(canChangeServerSetting(copy(role("server_admin")), actor, "manage_server"), true);
  assert.equal(canOpenServerSettings(copy(role("server_admin")), actor), true);
  assert.equal(canOpenChannelSettings(copy(role("update_channels")), actor), true);
  assert.equal(canChangeServerSetting(copy(role("update_channels")), actor, "manage_server"), false);
  // being an admin of this instance gives nothing there
  const admin = { ...actor, instanceRole: "ADMIN" };
  assert.equal(canChangeServerSetting(copy(role("update_channels")), admin, "manage_server"), false);
  assert.equal(
    canChangeChannelRoleAccess(copy({ ...role("update_channels", "update_roles"), position: 5 }), admin, {
      id: 2,
      position: 1,
    }),
    false,
  );
});

test("settings honor ownership, local instance admin, merged role grants and legacy channel permissions", () => {
  assert.equal(canChangeServerSetting({ ...server(), createdBy: 10 }, actor, "manage_server"), true);
  assert.equal(canChangeServerSetting(server(), { ...actor, instanceRole: "ADMIN" }, "manage_server"), true);
  assert.equal(canChangeServerSetting(server(role("server_admin")), actor, "manage_server"), true);
  const editor = server(role("update_channels"), role("update_roles"));
  assert.equal(canChangeServerSetting(editor, actor, "update_channels"), true);
  assert.equal(canChangeServerSetting(editor, actor, "update_roles"), true);
  assert.equal(canChangeServerSetting(editor, actor, "manage_server"), false);
  assert.equal(canOpenServerSettings(editor, actor), true);
  assert.equal(canOpenChannelSettings(server(role("manage_channels")), actor), true);
  assert.equal(canOpenChannelSettings(server(role("delete_channels")), actor), true);
});

test("server overview and role permissions do not imply channel editing", () => {
  assert.equal(canOpenServerSettings(server(role("manage_server")), actor), true);
  assert.equal(canOpenChannelSettings(server(role("manage_server")), actor), false);
  assert.equal(canOpenChannelSettings(server(role("update_roles")), actor), false);
  assert.equal(canChangeServerSetting(server(role("update_channels")), actor, "update_roles"), false);
});

test("numeric settings require explicit bounded whole numbers", () => {
  assert.equal(settingInteger("0", 99), 0);
  assert.equal(settingInteger(" 99 ", 99), 99);
  for (const input of ["", " ", "-1", "100", "2.5", "2e1", "Infinity", "12abc", "9007199254740993"]) {
    assert.equal(settingInteger(input, 99), null, input);
  }
});

test("channel access allows one's own rank, locks higher roles and recognises always-visible roles", () => {
  const ownRole = { ...role("update_roles"), id: 1, position: 20 };
  const space = server(ownRole);
  assert.equal(canChangeChannelRoleAccess(space, actor, { id: 2, position: 10 }), false);
  assert.equal(canChangeChannelRoleAccess(space, actor, ownRole), true);
  assert.equal(canChangeChannelRoleAccess(space, actor, { id: 3, position: 30 }), true);
  assert.equal(canChangeChannelRoleAccess(space, { ...actor, instanceRole: "ADMIN" }, { id: 2, position: 10 }), true);
  assert.equal(canChangeChannelRoleAccess({ ...space, createdBy: actor.id }, actor, { id: 2, position: 10 }), true);
  assert.equal(canChangeChannelRoleAccess(server(), actor, ownRole), false);
  assert.equal(roleAlwaysSeesChannels({ systemKey: "owner" }), true);
  assert.equal(roleAlwaysSeesChannels(role("server_admin")), true);
  assert.equal(roleAlwaysSeesChannels(role("update_roles")), false);
});

// ---------------------------------------------------------------------------
// Server events: the calendar a server can turn on, shown as swipeable cards
// ---------------------------------------------------------------------------

const visit = (node) =>
  node && typeof node === "object" ? [node, ...[node.props?.children ?? []].flat(Infinity).flatMap(visit)] : [];
const tick = () => new Promise(setImmediate);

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

/** The hook renderer's React, with a memo that keeps its value while its inputs are the same. */
function reactFor(renderer) {
  const same = (left, right) =>
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  return {
    ...renderer.react,
    useMemo(create, inputs) {
      const slot = renderer.react.useRef(null);
      if (!slot.current || !same(slot.current.inputs, inputs)) slot.current = { inputs, value: create() };
      return slot.current.value;
    },
    memo: (component) => component,
  };
}

const calendarServer = (grants = [], overrides = {}) => ({
  id: 1,
  name: "Calendar Club",
  createdBy: 1,
  config: JSON.stringify({ calendarsEnabled: true }),
  members: [{ userId: 10, roles: grants.length ? [role(...grants)] : [] }],
  ...overrides,
});
const at = (days, hour = 12) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).toISOString();
};
const calendarEvent = (id, days, overrides = {}) => ({
  id,
  serverId: 1,
  createdBy: 1,
  name: `Event ${id}`,
  banner: null,
  startsAt: at(days),
  endsAt: at(days, 13),
  allDay: false,
  description: null,
  location: null,
  channelId: null,
  attendeeIds: [],
  ...overrides,
});
const styleStubs = { makeStyles: () => () => ({}), useTheme: () => ({ colors: {} }) };
const themeStub = { radius: { sm: 6, md: 8, lg: 10, xl: 14, dock: 22, pill: 999 } };

test("events are offered only where a server turned its calendar on, to holders of each event permission", () => {
  assert.equal(serverHasCalendar(calendarServer()), true);
  // a server on another instance says whether it has one, and keeps its events
  assert.equal(serverHasCalendar(calendarServer([], { instance: "another.example" })), true);
  for (const space of [
    undefined,
    null,
    calendarServer([], { config: null }),
    calendarServer([], { config: JSON.stringify({ calendarsEnabled: "true" }) }),
    calendarServer([], { config: null, instance: "another.example" }),
  ]) {
    assert.equal(serverHasCalendar(space), false);
  }
  const creator = calendarServer(["create_events"]);
  assert.equal(canChangeServerSetting(creator, actor, "create_events"), true);
  assert.equal(canChangeServerSetting(creator, actor, "update_events"), false);
  assert.equal(canChangeServerSetting(creator, actor, "delete_events"), false);
  for (const permission of ["create_events", "update_events", "delete_events"]) {
    assert.equal(canChangeServerSetting(calendarServer(["server_admin"]), actor, permission), true);
    assert.equal(canChangeServerSetting(calendarServer(), actor, permission), false);
    assert.equal(canChangeServerSetting(calendarServer([], { createdBy: 10 }), actor, permission), true);
  }
});

test("event cards say how an event stands against today and reach half a year either side", () => {
  const now = new Date(2026, 10, 24, 12);
  const on = (date, hour) => new Date(2026, 10, date, hour).toISOString();
  const timed = (startDate, startHour, endDate, endHour) => ({
    startsAt: on(startDate, startHour),
    endsAt: on(endDate, endHour),
    allDay: false,
  });
  assert.deepEqual(eventTiming(timed(24, 9, 24, 15), now), { state: "now", label: "Happening now" });
  assert.deepEqual(eventTiming(timed(24, 18, 24, 20), now), { state: "upcoming", label: "Today" });
  assert.deepEqual(eventTiming(timed(25, 9, 25, 10), now), { state: "upcoming", label: "Tomorrow" });
  assert.deepEqual(eventTiming(timed(30, 9, 30, 10), now), { state: "upcoming", label: "In 6 days" });
  assert.deepEqual(eventTiming(timed(24, 8, 24, 9), now), { state: "past", label: "Earlier today" });
  assert.deepEqual(eventTiming(timed(23, 8, 23, 9), now), { state: "past", label: "Yesterday" });
  assert.deepEqual(eventTiming(timed(14, 8, 14, 9), now), { state: "past", label: "10 days ago" });
  const allDay = { startsAt: "2026-11-24T00:00:00.000Z", endsAt: "2026-11-25T00:00:00.000Z", allDay: true };
  assert.deepEqual(eventTiming(allDay, now), { state: "now", label: "Today" });
  assert.match(formatEventWhen(allDay, now), /All day$/);
  assert.equal(formatEventHours(allDay), "All day");
  assert.equal(
    attendanceSummary({
      attendeeIds: [1, 2, 3, 4],
      attendeeResponses: { 1: "accepted", 2: "accepted", 4: "declined" },
    }),
    "2 accepted · 1 not attending · 1 not responded",
  );
  assert.equal(timeValue(6, 5), "06:05");
  const reach = calendarCardWindow(now);
  assert.equal(sdk.localDateValue(reach.from), "2026-05-28");
  assert.equal(sdk.localDateValue(reach.to), "2027-05-23");
  // the server lists at most a year at once
  assert.ok(reach.to.getTime() - reach.from.getTime() <= 366 * 86400000);
});

function eventsScreen(
  t,
  {
    server = calendarServer(["create_events", "update_events"]),
    events,
    unreadIds = [],
    inbox = { invitations: [], unreadCount: 0, loaded: true, error: null },
    reads = [],
  } = {},
) {
  const listed = [];
  const seen = [];
  const navigated = [];
  let unread = unreadIds;
  let Screen;
  const navigation = { goBack() {}, navigate: (...args) => navigated.push(args) };
  let route = { params: { serverId: 1 } };
  const renderer = createHookRenderer(() => Screen({ navigation, route }));
  const modules = {
    react: reactFor(renderer),
    "react-native": {
      ActivityIndicator: "ActivityIndicator",
      Alert: { alert() {} },
      FlatList: "FlatList",
      Pressable: "Pressable",
      RefreshControl: "RefreshControl",
      ScrollView: "ScrollView",
      View: "View",
      useWindowDimensions: () => ({ width: 400 }),
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
    "@refract-chat/sdk": {
      ...sdk,
      api: { calendar: { get: async () => ({ event: events[0] }), remove: async () => ({}) } },
    },
    "../components/Button": { Button: "Button" },
    "../components/calendar/EventCard": { EventCard: "EventCard" },
    "../components/calendar/MonthGrid": { MonthBar: "MonthBar", MonthGrid: "MonthGrid" },
    "../components/Icon": { Icon: "Icon" },
    "../components/Screen": { Screen: "Screen" },
    "../components/ScreenHeader": { ScreenHeader: "ScreenHeader" },
    "../components/SettingsRows": { Hint: "Hint" },
    "../components/Text": { Text: "Text" },
    "../contexts/DataContext": { useData: () => ({ servers: [server] }) },
    "../contexts/SessionContext": {
      useSession: () => ({ user: actor, instanceUrl: "https://one.example", token: "t" }),
    },
    "../contexts/ThemeContext": styleStubs,
    "../hooks/useServerCalendar": {
      useCalendarEvents(serverId, enabled, from, to) {
        listed.push({ serverId, enabled, from, to });
        return { events: enabled ? events : [], loaded: true, loading: false, error: null, reload() {} };
      },
      useCalendarUnread: () => ({
        count: unread.length,
        eventIds: unread,
        reload() {},
        async markSeen(eventId) {
          seen.push(eventId);
          unread = unread.filter((id) => id !== eventId);
        },
      }),
    },
    "../hooks/useCalendarInbox": { useCalendarInbox: () => inbox },
    "../lib/calendar": calendar,
    "../lib/calendarInbox": { calendarInbox: { markRead: async (id) => reads.push(id) }, invitationFor },
    "../lib/media": { mediaSource: () => null },
    "../lib/serverSettings": { canChangeServerSetting },
    "../theme": themeStub,
  };
  Screen = evaluate("../src/screens/CalendarScreen.tsx", modules).CalendarScreen;
  renderer.flush();
  t.after(() => renderer.unmount());
  const part = (name) =>
    visit(renderer.tree).find((node) => typeof node.type === "function" && node.type.name === name);
  return {
    renderer,
    listed,
    seen,
    navigated,
    pager: () => part("EventPager")?.props,
    month: () => part("MonthView")?.props,
    tools: () =>
      visit(visit(renderer.tree).find((node) => node.type === "ScreenHeader").props.right)
        .filter((node) => node.type === "Pressable")
        .map((node) => node.props),
    arrive(params) {
      route = { params: { serverId: 1, ...params } };
      renderer.flush();
    },
    async settle() {
      await tick();
      renderer.flush();
    },
  };
}

test("events open as cards in the order they happen, on the next one coming up, and a card shown stops being new", async (t) => {
  const events = [calendarEvent(4, 9), calendarEvent(1, -20), calendarEvent(3, 2), calendarEvent(2, -3)];
  const app = eventsScreen(t, { events, unreadIds: [3, 4] });
  const pager = app.pager();
  assert.deepEqual(
    pager.events.map((event) => event.id),
    [1, 2, 3, 4],
  );
  // earlier events are to one side of where it opens and later ones to the other
  assert.equal(pager.next, 2);
  assert.equal(pager.currentId, null);
  assert.deepEqual([pager.canUpdate, pager.canDelete], [true, false]);
  const cards = app.listed.at(-1);
  assert.equal(cards.enabled, true);
  assert.equal(sdk.localDateValue(cards.from), sdk.localDateValue(calendarCardWindow(new Date()).from));
  assert.equal(sdk.localDateValue(cards.to), sdk.localDateValue(calendarCardWindow(new Date()).to));

  // the pager reports the card it rests on
  pager.onShow(3);
  await app.settle();
  assert.deepEqual(app.seen, [3]);
  assert.equal(app.pager().currentId, 3);
  // it keeps its "New" mark for this visit, though it no longer counts
  assert.ok(app.pager().fresh.has(3) && app.pager().fresh.has(4));
  app.pager().onShow(2);
  await app.settle();
  assert.deepEqual(app.seen, [3]);
  app.pager().onShow(4);
  await app.settle();
  assert.deepEqual(app.seen, [3, 4]);
});

test("the header button swaps the cards for the calendar and back, and an event opened there moves the cards to its day", async (t) => {
  const far = calendarEvent(9, 400);
  const app = eventsScreen(t, { events: [calendarEvent(1, 1), far] });
  assert.deepEqual(
    app.tools().map((tool) => tool.accessibilityLabel),
    ["Show the calendar", "Create event"],
  );
  app.tools()[1].onPress();
  assert.deepEqual(app.navigated.at(-1), ["CalendarEventForm", { serverId: 1, date: undefined }]);

  app.tools()[0].onPress();
  app.renderer.flush();
  assert.equal(app.pager(), undefined);
  assert.equal(app.listed.at(-1).enabled, false);
  assert.equal(app.tools()[0].accessibilityLabel, "Show event cards");
  const month = app.month();
  assert.equal(month.day, sdk.localDateValue(new Date()));
  // creating from the calendar starts the event on the day chosen there
  month.onDay("2027-03-09");
  app.renderer.flush();
  app.tools()[1].onPress();
  assert.deepEqual(app.navigated.at(-1), ["CalendarEventForm", { serverId: 1, date: "2027-03-09" }]);

  // an event more than half a year away is beyond the cards until they are moved to it
  app.month().onOpen(far);
  app.renderer.flush();
  assert.equal(app.month(), undefined);
  assert.equal(app.pager().currentId, 9);
  const moved = app.listed.at(-1);
  assert.equal(moved.enabled, true);
  assert.equal(sdk.localDateValue(moved.from), sdk.localDateValue(calendarCardWindow(new Date(far.startsAt)).from));

  // arriving from a saved event shows that event's card
  app.arrive({ eventId: 1, day: sdk.localDateValue(new Date(at(1))), focus: 1 });
  assert.equal(app.pager().currentId, 1);
  assert.equal(
    sdk.localDateValue(app.listed.at(-1).from),
    sdk.localDateValue(calendarCardWindow(new Date(at(1))).from),
  );
});

test("members without event permissions only look, and a server without a calendar shows none", (t) => {
  const viewer = eventsScreen(t, { server: calendarServer(), events: [calendarEvent(1, 1)] });
  assert.deepEqual(
    viewer.tools().map((tool) => tool.accessibilityLabel),
    ["Show the calendar"],
  );
  assert.deepEqual([viewer.pager().canUpdate, viewer.pager().canDelete], [false, false]);

  const off = eventsScreen(t, {
    server: calendarServer(["server_admin"], { config: "{}" }),
    events: [calendarEvent(1, 1)],
  });
  assert.equal(off.pager(), undefined);
  assert.equal(visit(off.renderer.tree).find((node) => node.type === "ScreenHeader").props.right, null);
  assert.ok(visit(off.renderer.tree).some((node) => node.type === "Hint"));
  assert.ok(off.listed.every((call) => call.enabled === false));
});

function eventForm(t, { event, date, members = [] } = {}) {
  const calls = [];
  const alerts = [];
  const uploads = [];
  const navigation = {
    goBack() {},
    dispatch: (action) => calls.push(["dispatch", action]),
    popTo: (...args) => calls.push(["popTo", ...args]),
  };
  const route = { params: { serverId: 1, eventId: event?.id, date } };
  let guard = null;
  let picked = null;
  let Screen;
  // the screen reads the event, then hands it to its form: both are rendered here, one after the other
  const renderer = createHookRenderer(() => {
    const outer = Screen({ navigation, route });
    const form = visit(outer).find((node) => typeof node.type === "function" && node.type.name === "EventForm");
    return form ? form.type(form.props) : outer;
  });
  const server = calendarServer(["create_events", "update_events"]);
  const channels = [
    { id: 10, name: "general", type: sdk.ChannelType.SERVER_TEXT, serverId: 1 },
    { id: 20, name: "Lounge", type: sdk.ChannelType.SERVER_VOICE, serverId: 1 },
  ];
  const modules = {
    react: reactFor(renderer),
    "react-native": {
      ActivityIndicator: "ActivityIndicator",
      Alert: { alert: (...args) => alerts.push(args) },
      Image: "Image",
      ScrollView: "ScrollView",
      View: "View",
    },
    "@react-navigation/native": {
      usePreventRemove(prevent, callback) {
        guard = { prevent, callback };
      },
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ bottom: 0 }) },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        calendar: {
          get: async () => ({ event }),
          async create(serverId, input) {
            calls.push(["create", serverId, input]);
            return {
              event: calendarEvent(77, 0, {
                startsAt: input.startsAt,
                endsAt: input.endsAt,
                allDay: input.allDay,
              }),
            };
          },
          async update(serverId, eventId, input) {
            calls.push(["update", serverId, eventId, input]);
            return { event: { ...event, ...input } };
          },
        },
      },
    },
    "../components/Button": { Button: "Button" },
    "../components/calendar/CalendarPickers": {
      AttendeePickerSheet: "AttendeePickerSheet",
      ChannelPickerSheet: "ChannelPickerSheet",
      DatePickerSheet: "DatePickerSheet",
      TimePickerSheet: "TimePickerSheet",
    },
    "../components/LocationPickerSheet": { LocationPickerSheet: "LocationPickerSheet" },
    "../components/LocationPreview": { LocationPreview: "LocationPreview" },
    "../components/Screen": { Screen: "Screen" },
    "../components/ScreenHeader": { ScreenHeader: "ScreenHeader" },
    "../components/SettingsRows": {
      Card: "Card",
      Hint: "Hint",
      Row: "Row",
      SectionLabel: "SectionLabel",
      SwitchRow: "SwitchRow",
    },
    "../components/Text": { Text: "Text" },
    "../components/TextField": { TextField: "TextField" },
    "../contexts/DataContext": {
      useData: () => ({
        servers: [server],
        channelsByServer: { 1: { channels, categories: [] } },
        loadServerChannels() {},
      }),
    },
    "../contexts/SessionContext": {
      useSession: () => ({ user: actor, instance: null, instanceUrl: "https://one.example", token: "t" }),
    },
    "../contexts/ThemeContext": styleStubs,
    "../hooks/useServerCalendar": {
      useCalendarAttendeeOptions: (channelId) => ({
        members: channelId === null ? [] : members,
        loading: false,
        error: null,
        ready: channelId !== null,
        reload() {},
      }),
    },
    "../lib/calendar": calendar,
    "../lib/media": { mediaSource: (_url, _token, media) => (media ? { uri: media.url } : null) },
    "../lib/profileMedia": {
      pickProfilePicture: async () => picked,
      async uploadProfilePicture(file, mediaType) {
        uploads.push([file.name, mediaType]);
        return { mediaId: 501 };
      },
    },
    "../lib/serverSettings": { canChangeServerSetting },
  };
  Screen = evaluate("../src/screens/CalendarEventFormScreen.tsx", modules).CalendarEventFormScreen;
  renderer.flush();
  t.after(() => renderer.unmount());
  const find = (key, value) => visit(renderer.tree).find((node) => node.props?.[key] === value)?.props;
  return {
    renderer,
    calls,
    alerts,
    uploads,
    find,
    guard: () => guard,
    sheet: (title) => find("title", title),
    part: (type) => visit(renderer.tree).find((node) => node.type === type)?.props,
    offer(file) {
      picked = file;
    },
    async settle() {
      await tick();
      await tick();
      renderer.flush();
    },
  };
}

test("a new event is built from the pickers, uploads its banner only when saved, and returns to that event's card", async (t) => {
  const app = eventForm(t, { date: "2026-12-05" });
  // nothing entered: leaving loses nothing, so nothing stands in the way
  assert.equal(app.guard().prevent, false);
  assert.equal(app.find("label", "Date").value, formatDateValue("2026-12-05"));

  app.find("label", "Name").onChangeText("Quiz night");
  app.renderer.flush();
  assert.equal(app.guard().prevent, true);
  app.guard().callback({ data: { action: { type: "GO_BACK" } } });
  const [title, , buttons] = app.alerts.at(-1);
  assert.equal(title, "Discard this event?");
  assert.deepEqual(
    buttons.map((button) => button.text),
    ["Keep editing", "Discard"],
  );
  buttons[1].onPress();
  assert.deepEqual(app.calls.at(-1), ["dispatch", { type: "GO_BACK" }]);

  // a time is required; the form says so rather than saving
  app.find("title", "Create event").onPress();
  await app.settle();
  assert.equal(app.calls.filter(([name]) => name === "create").length, 0);
  assert.ok(visit(app.renderer.tree).some((node) => node.props?.accessibilityRole === "alert"));

  app.sheet("Start time").onSelect("18:30");
  app.renderer.flush();
  // an hour-long event is suggested from the first start time
  assert.equal(app.sheet("End time").value, "19:30");
  app.offer({ uri: "file:///banner.jpg", name: "banner.jpg", mimeType: "image/jpeg", isImage: true });
  app.find("title", "Choose banner").onPress();
  await app.settle();
  assert.equal(app.find("title", "Replace banner").disabled, false);
  assert.deepEqual(app.uploads, []);

  app.find("title", "Create event").onPress();
  await app.settle();
  assert.deepEqual(app.uploads, [["banner.jpg", sdk.MediaType.SERVER_BANNER]]);
  assert.deepEqual(
    app.calls.find(([name]) => name === "create"),
    [
      "create",
      1,
      {
        name: "Quiz night",
        startsAt: new Date(2026, 11, 5, 18, 30).toISOString(),
        endsAt: new Date(2026, 11, 5, 19, 30).toISOString(),
        allDay: false,
        banner: 501,
        description: null,
        location: null,
        channelId: null,
        attendeeIds: [],
      },
    ],
  );
  const [, screen, params] = app.calls.find(([name]) => name === "popTo");
  assert.equal(screen, "Calendar");
  assert.deepEqual({ ...params, focus: 0 }, { serverId: 1, eventId: 77, day: "2026-12-05", focus: 0 });
  // saved: going back is no longer a loss
  assert.equal(app.guard().prevent, false);
});

test("changing an event sends only what changed, and tags only people who can see its channel", async (t) => {
  const event = calendarEvent(5, 3, {
    name: "Raid",
    description: "Bring potions",
    channelId: 10,
    attendeeIds: [2, 3],
    banner: { url: "/media/banner.png" },
  });
  const person = (id) => ({ id, username: `user${id}`, isBot: false });
  const app = eventForm(t, { event, members: [person(2), person(4)] });
  await app.settle();
  assert.equal(app.find("label", "Name").value, "Raid");
  // user 3 can no longer see the channel, which is not this person's edit to be asked about
  assert.deepEqual(app.part("AttendeePickerSheet").selected, [2]);
  assert.equal(app.guard().prevent, false);

  app.find("label", "Description").onChangeText("Bring potions and snacks");
  app.renderer.flush();
  app.guard().callback({ data: { action: { type: "GO_BACK" } } });
  assert.equal(app.alerts.at(-1)[0], "Discard your changes?");
  app.find("title", "Save changes").onPress();
  await app.settle();
  const [, , eventId, input] = app.calls.find(([name]) => name === "update");
  assert.equal(eventId, 5);
  assert.deepEqual(input, {
    name: "Raid",
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    allDay: false,
    description: "Bring potions and snacks",
    location: null,
    // the server is told of the attendee who dropped out, but the banner and channel are left alone
    attendeeIds: [2],
  });
  assert.deepEqual(app.uploads, []);
});

test("clearing an event's channel clears its attendees, and an all-day event needs no times", async (t) => {
  const app = eventForm(t, {
    event: calendarEvent(6, 2, { channelId: 10, attendeeIds: [2] }),
    members: [{ id: 2, username: "user2", isBot: false }],
  });
  await app.settle();
  app.part("ChannelPickerSheet").onSelect(null);
  app.find("label", "All day").onChange(true);
  app.sheet("End date").onSelect("");
  app.renderer.flush();
  assert.equal(app.find("label", "Attendees"), undefined);
  assert.equal(app.find("label", "Time"), undefined);
  app.find("title", "Save changes").onPress();
  await app.settle();
  const input = app.calls.find(([name]) => name === "update")[3];
  const day = sdk.localDateValue(new Date(at(2)));
  assert.deepEqual(
    { startsAt: input.startsAt, allDay: input.allDay, channelId: input.channelId, attendeeIds: input.attendeeIds },
    { startsAt: `${day}T00:00:00.000Z`, allDay: true, channelId: null, attendeeIds: [] },
  );
  assert.equal(Date.parse(input.endsAt) - Date.parse(input.startsAt), 86400000);
});

// ---------------------------------------------------------------------------
// Event invitations and reminders
// ---------------------------------------------------------------------------

const invitationTo = (id, days, changes = {}) => ({
  id,
  event: calendarEvent(id + 100, days),
  serverName: "Calendar Club",
  invitedBy: 2,
  status: "pending",
  readAt: null,
  ...changes,
});

test("event invitations are one list for the whole app: ordered, answered, read and forgotten at sign-out", async (t) => {
  let listed = [
    invitationTo(1, 3),
    invitationTo(2, 1),
    invitationTo(3, -2),
    invitationTo(4, 5, { status: "accepted", readAt: "2026-01-01T00:00:00.000Z" }),
  ];
  const calls = [];
  let fail = false;
  const calendarApi = sdk.api.calendar;
  calendarApi.invitations = async () => {
    if (fail) throw { code: "internal_server_error", message: "Invitations are unavailable" };
    return { invitations: listed, unreadCount: listed.filter((item) => !item.readAt).length };
  };
  calendarApi.respondToInvitation = async (id, status) => {
    calls.push(["respond", id, status]);
    const answered = { ...listed.find((item) => item.id === id), status, readAt: "2026-01-02T00:00:00.000Z" };
    listed = listed.map((item) => (item.id === id ? answered : item));
    return { invitation: answered };
  };
  calendarApi.markInvitationRead = async (id) => {
    calls.push(["read", id]);
    return {};
  };
  t.after(() => {
    delete calendarApi.invitations;
    delete calendarApi.respondToInvitation;
    delete calendarApi.markInvitationRead;
    calendarInbox.reset();
  });
  calendarInbox.reset();
  let changes = 0;
  const stop = calendarInbox.subscribe(() => changes++);
  assert.equal(calendarInbox.get().loaded, false);
  await calendarInbox.load();
  assert.ok(changes > 0);
  assert.deepEqual([calendarInbox.get().loaded, calendarInbox.get().unreadCount], [true, 3]);
  // events already over are not worth listing, and the soonest comes first
  assert.deepEqual(
    currentInvitations(calendarInbox.get()).map((item) => item.id),
    [2, 1, 4],
  );
  assert.equal(invitationsAwaitingAnswer(calendarInbox.get()), 2);
  assert.equal(invitationFor(calendarInbox.get(), 101).id, 1);
  assert.equal(invitationFor(calendarInbox.get(), 999), null);

  // answering also marks it read
  await calendarInbox.respond(1, "accepted");
  assert.deepEqual(calls, [["respond", 1, "accepted"]]);
  assert.equal(invitationFor(calendarInbox.get(), 101).status, "accepted");
  assert.deepEqual([calendarInbox.get().unreadCount, invitationsAwaitingAnswer(calendarInbox.get())], [2, 1]);

  // an invitation is told it was read once, not each time its event is looked at
  await calendarInbox.markRead(2);
  await calendarInbox.markRead(2);
  await calendarInbox.markRead(1);
  assert.deepEqual(calls.slice(1), [["read", 2]]);
  assert.equal(calendarInbox.get().unreadCount, 1);

  // a failed read keeps what was held, and says so
  fail = true;
  await calendarInbox.load();
  assert.equal(calendarInbox.get().error, "Invitations are unavailable");
  assert.equal(calendarInbox.get().invitations.length, 4);

  // an answer that arrives after signing out belongs to nobody
  fail = false;
  let release;
  calendarApi.invitations = () =>
    new Promise((resolve) => (release = () => resolve({ invitations: listed, unreadCount: 1 })));
  const slow = calendarInbox.load();
  calendarInbox.reset();
  release();
  await slow;
  assert.deepEqual(calendarInbox.get(), { invitations: [], unreadCount: 0, loaded: false, error: null });
  stop();
});

test("an event's card is where its invitation is read", async (t) => {
  const reads = [];
  const app = eventsScreen(t, {
    events: [calendarEvent(101, 2), calendarEvent(102, 4)],
    inbox: {
      invitations: [invitationTo(1, 2), invitationTo(2, 4, { readAt: "2026-01-01T00:00:00.000Z" })],
      unreadCount: 1,
      loaded: true,
      error: null,
    },
    reads,
  });
  app.pager().onShow(102);
  await app.settle();
  assert.deepEqual(reads, [], "already read");
  app.pager().onShow(101);
  await app.settle();
  assert.deepEqual(reads, [1]);
});

function alertsBridge(t, { status = "online", preferences = {}, suppressed = false } = {}) {
  const handlers = new Map();
  const socket = {
    on(event, handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () =>
        handlers.set(
          event,
          (handlers.get(event) ?? []).filter((held) => held !== handler),
        );
    },
    emit: (event, payload) => (handlers.get(event) ?? []).forEach((handler) => handler(payload)),
  };
  const state = {
    pending: [],
    inbox: { invitations: [], unreadCount: 0, loaded: true, error: null },
    user: { id: 10, activeStatus: status },
    preferences,
  };
  const calls = [];
  const sounds = [];
  const toasts = [];
  const opened = [];
  const dismissed = [];
  let Bridge;
  const renderer = createHookRenderer(() => Bridge());
  const modules = {
    react: reactFor(renderer),
    "react-native": {
      Alert: { alert: (...args) => calls.push(["alert", args[0]]) },
      AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
      Pressable: "Pressable",
      View: "View",
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0 }) },
    "@refract-chat/sdk": {
      ...sdk,
      api: {
        calendar: {
          pendingReminders: async () => {
            calls.push(["pending"]);
            return { reminders: [...state.pending] };
          },
          async snoozeReminder(id) {
            calls.push(["snooze", id]);
            state.pending = state.pending.filter((reminder) => reminder.id !== id);
          },
          async dismissReminder(id) {
            calls.push(["dismiss", id]);
            state.pending = state.pending.filter((reminder) => reminder.id !== id);
          },
        },
      },
    },
    "../contexts/DataContext": { useData: () => ({ displayName: (id) => `user${id}` }) },
    "../contexts/PreferencesContext": { usePreferences: () => ({ preferences: state.preferences }) },
    "../contexts/SessionContext": {
      useSession: () => ({ user: state.user, instanceUrl: "https://one.example", status: "signedIn" }),
    },
    "../contexts/SocketContext": { useSocket: () => ({ socket }) },
    "../contexts/ThemeContext": styleStubs,
    "../contexts/ToastContext": { useToast: () => ({ show: (notice) => toasts.push(notice) }) },
    "../lib/appAudio": { appAudio: { play: (sound) => sounds.push(sound) } },
    "../lib/calendar": calendar,
    "../lib/calendarInbox": {
      calendarInbox: { reset() {}, load: async () => calls.push(["invitations"]), get: () => state.inbox },
    },
    "../lib/pushNotifications": {
      areNotificationsSuppressed: () => suppressed,
      dismissPushNotifications: async (matches) => dismissed.push(matches),
      markForegroundEventNotice: (type, id) => calls.push(["told", type, id]),
    },
    "../lib/pushTarget": { pushTargetMatchesSession: () => true },
    "../navigation/ref": {
      navigationRef: { isReady: () => true, navigate: (...args) => opened.push(args) },
    },
    "../theme": themeStub,
    "./Button": { Button: "Button" },
    "./Icon": { Icon: "Icon" },
    "./Text": { Text: "Text" },
  };
  Bridge = evaluate("../src/components/CalendarAlertsBridge.tsx", modules).CalendarAlertsBridge;
  renderer.flush();
  t.after(() => renderer.unmount());
  const texts = () =>
    visit(renderer.tree)
      .filter((node) => node.type === "Text")
      .map((node) => node.props.children.flat(Infinity).join(""));
  return {
    renderer,
    socket,
    state,
    calls,
    sounds,
    toasts,
    opened,
    dismissed,
    texts,
    button: (title) => visit(renderer.tree).find((node) => node.type === "Button" && node.props.title === title)?.props,
    async settle() {
      await tick();
      await tick();
      renderer.flush();
    },
  };
}

const reminderFor = (id, minutes, changes = {}) => ({
  id,
  userId: 10,
  serverId: 1,
  serverName: "Calendar Club",
  event: {
    ...calendarEvent(id + 200, 0),
    name: "Quiz night",
    startsAt: new Date(Date.now() + minutes * 60_000).toISOString(),
    endsAt: new Date(Date.now() + (minutes + 60) * 60_000).toISOString(),
  },
  dueAt: new Date().toISOString(),
  stage: "initial",
  canSnooze: true,
  ...changes,
});

test("a reminder shows over the app with its sound once, and can be opened, snoozed or dismissed", async (t) => {
  const app = alertsBridge(t);
  await app.settle();
  assert.equal(app.renderer.tree, null, "nothing due");

  app.state.pending = [reminderFor(5, 15)];
  app.socket.emit(sdk.SocketEventType.CALENDAR_REMINDER, app.state.pending[0]);
  await app.settle();
  assert.ok(app.texts().includes("Quiz night"));
  assert.ok(app.texts().some((text) => /^Starts in 15 minutes · /.test(text)));
  assert.deepEqual(app.sounds, ["danger"]);
  // a push for the same reminder, still on its way, will not sound again
  assert.ok(app.calls.some((call) => call.join() === "told,event_reminder,5"));
  // reading it again does not sound again
  app.socket.emit(sdk.SocketEventType.CALENDAR_UPDATED, { serverId: 1 });
  await app.settle();
  assert.deepEqual(app.sounds, ["danger"]);

  app.button("Snooze to 5 min").onPress();
  await app.settle();
  assert.ok(app.calls.some((call) => call.join() === "snooze,5"));
  assert.equal(app.renderer.tree, null);

  // back five minutes before, with nothing left to snooze to
  app.state.pending = [reminderFor(5, 5, { stage: "snoozed", canSnooze: false })];
  app.socket.emit(sdk.SocketEventType.CALENDAR_REMINDER, app.state.pending[0]);
  await app.settle();
  assert.deepEqual(app.sounds, ["danger", "danger"]);
  assert.equal(app.button("Snooze to 5 min"), undefined);
  app.button("View event").onPress();
  await app.settle();
  assert.ok(app.calls.some((call) => call.join() === "dismiss,5"));
  assert.deepEqual(app.opened[0].slice(0, 1), ["Calendar"]);
  assert.deepEqual(
    { serverId: app.opened[0][1].serverId, eventId: app.opened[0][1].eventId },
    { serverId: 1, eventId: 205 },
  );
  assert.equal(app.renderer.tree, null);
});

test("reminders stay away in Do Not Disturb and when switched off, and an invitation alerts only on the server's word", async (t) => {
  for (const options of [{ status: "dnd" }, { preferences: { calendarRemindersEnabled: false } }]) {
    const quiet = alertsBridge(t, options);
    quiet.state.pending = [reminderFor(5, 15)];
    quiet.socket.emit(sdk.SocketEventType.CALENDAR_REMINDER, quiet.state.pending[0]);
    await quiet.settle();
    assert.equal(quiet.renderer.tree, null, JSON.stringify(options));
    assert.equal(
      quiet.calls.some(([name]) => name === "pending"),
      false,
    );
    assert.deepEqual(quiet.sounds, []);
  }

  const app = alertsBridge(t);
  app.state.inbox = { invitations: [invitationTo(7, 2)], unreadCount: 1, loaded: true, error: null };
  // without the server's word the invitation only joins the list
  app.socket.emit(sdk.SocketEventType.CALENDAR_INVITATIONS_UPDATED, { invitationId: 7 });
  await app.settle();
  assert.deepEqual([app.toasts.length, app.sounds.length], [0, 0]);
  assert.ok(app.calls.some(([name]) => name === "invitations"));

  app.socket.emit(sdk.SocketEventType.CALENDAR_INVITATIONS_UPDATED, { invitationId: 7, notify: true });
  await app.settle();
  assert.deepEqual(app.sounds, ["danger"]);
  assert.equal(app.toasts.length, 1);
  assert.equal(app.toasts[0].title, "user2 invited you to Event 107");
  assert.equal(app.toasts[0].actionLabel, "View event");
  app.toasts[0].onPress();
  assert.deepEqual(
    { serverId: app.opened[0][1].serverId, eventId: app.opened[0][1].eventId },
    { serverId: 1, eventId: 107 },
  );

  // already answered on another device by the time it is read: old news
  app.state.inbox = {
    invitations: [invitationTo(7, 2, { status: "accepted", readAt: "2026-01-01T00:00:00.000Z" })],
    unreadCount: 0,
    loaded: true,
    error: null,
  };
  app.socket.emit(sdk.SocketEventType.CALENDAR_INVITATIONS_UPDATED, { invitationId: 7, notify: true });
  await app.settle();
  assert.equal(app.toasts.length, 1);

  // the phone's own quiet (Do Not Disturb set a moment ago) holds the banner and sound too
  const muted = alertsBridge(t, { suppressed: true });
  muted.state.inbox = { invitations: [invitationTo(8, 2)], unreadCount: 1, loaded: true, error: null };
  muted.socket.emit(sdk.SocketEventType.CALENDAR_INVITATIONS_UPDATED, { invitationId: 8, notify: true });
  await muted.settle();
  assert.deepEqual([muted.toasts.length, muted.sounds.length], [0, 0]);
});
