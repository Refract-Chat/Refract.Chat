import assert from "node:assert/strict";
import { test } from "node:test";
import type { IChannel, IServer } from "@refract-chat/sdk";
import { APP_AUDIO_PROCESSOR } from "../../../electron/src/shared/desktopProtocol.ts";
import { badgeCounts } from "../../src/lib/badgeCounts.ts";
import {
  callName,
  callSoundboard,
  callStatus,
  callTitle,
  canUseCallSoundboard,
  hasCall,
} from "../../src/lib/callBar.ts";
import { electronAPI } from "../../src/lib/electron.ts";
import { AVATAR_STILL_SIZE, coverRect } from "../../src/lib/avatarStill.ts";
import {
  ACCEPTED,
  AvatarStills,
  MAX_PERSON_ID_LENGTH,
  PacedLoads,
  SIGNED_OUT_STATE,
  callRoster,
  findListedSound,
  listedPeople,
  localControlState,
  personId,
  refuse,
  refusePlaySound,
  retryDelay,
  sameRoster,
  soundList,
  speakingIds,
  switchTo,
  voiceChannelList,
  type CallPersonInput,
  type PictureOwner,
  type StateInputs,
} from "../../src/lib/localControl.ts";
import { localControlLink } from "../../src/lib/localControlLink.ts";
import { showDesktopNotification } from "../../src/lib/notifications.ts";
import { latestUnread } from "../../src/lib/latestUnread.ts";
import { openLatestUnread, setLatestUnreadHandler } from "../../src/lib/shell.ts";
import { applySystemDateFormat, systemLocaleTag } from "../../src/lib/systemDateFormat.ts";

test("the app-audio worklet registers the processor name used by the renderer", async () => {
  const registered: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "registerProcessor");
  Object.defineProperty(globalThis, "registerProcessor", {
    configurable: true,
    value: (name: string) => registered.push(name),
  });
  try {
    // A fresh module instance also works when queue tests imported the worklet first.
    await import("../../src/lib/appAudio.worklet.js?protocol-test");
    assert.deepEqual(registered, [APP_AUDIO_PROCESSOR]);
  } finally {
    if (previous) Object.defineProperty(globalThis, "registerProcessor", previous);
    else Reflect.deleteProperty(globalThis, "registerProcessor");
  }
});

test("in the Windows desktop app, notifications go through the app, which answers clicks from the notification centre", async () => {
  const shown: { id: string; title: string; tag?: string | null; icon?: string | null }[] = [];
  const closedByPage: string[] = [];
  let clicked = (_id: string) => {};
  let dismissed = (_id: string) => {};
  const saved = { window: Reflect.get(globalThis, "window"), Notification: Reflect.get(globalThis, "Notification") };
  Object.assign(globalThis, {
    Notification: { permission: "granted" },
    window: {
      Notification: {},
      electronAPI: {
        showNotification: (notification: (typeof shown)[number]) => shown.push(notification),
        closeNotification: (id: string) => closedByPage.push(id),
        onNotificationClick: (callback: (id: string) => void) => ((clicked = callback), () => {}),
        onNotificationClosed: (callback: (id: string) => void) => ((dismissed = callback), () => {}),
      },
    },
  });
  // the app is sent each one once its picture is ready (none here)
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  try {
    const opened: string[] = [];
    const gone: string[] = [];
    const show = (tag: string) => {
      const notification = showDesktopNotification({ title: tag, tag, onClick: () => opened.push(tag) })!;
      notification.addEventListener("close", () => gone.push(tag));
      return notification;
    };

    show("channel-1");
    await settle();
    assert.equal(shown.length, 1);
    assert.equal(shown[0].icon, null);
    // long after the toast timed out, the app reports the click; it opens the conversation once
    clicked(shown[0].id);
    clicked(shown[0].id);
    assert.deepEqual(opened, ["channel-1"]);
    assert.deepEqual(gone, ["channel-1"]);

    // dismissed without a click
    show("channel-2");
    await settle();
    dismissed(shown[1].id);
    clicked(shown[1].id);
    assert.deepEqual(opened, ["channel-1"]);
    assert.deepEqual(gone, ["channel-1", "channel-2"]);

    // closed by the page before its picture was ready: never sent, and the app is told to forget it
    show("channel-3").close();
    await settle();
    assert.equal(shown.length, 2);
    assert.equal(closedByPage.length, 1);

    // a newer one with the same tag replaces it, which the app does itself
    show("channel-4");
    await settle();
    show("channel-4");
    await settle();
    assert.deepEqual(gone, ["channel-1", "channel-2", "channel-3", "channel-4"]);
    clicked(shown[2].id);
    assert.deepEqual(opened, ["channel-1"]);
    clicked(shown[3].id);
    assert.deepEqual(opened, ["channel-1", "channel-4"]);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("in the desktop app, dates follow the system's regional format unless a call names its own locale", () => {
  const moment = new Date(2026, 10, 25, 15, 4);
  const afternoon = /3:04[^0-9]*pm/i;
  const native = {
    date: moment.toLocaleDateString("en-AU"),
    us: moment.toLocaleString("en-US"),
    default: moment.toLocaleString(),
  };
  assert.equal(systemLocaleTag(null), null);
  assert.equal(systemLocaleTag({ locale: "not a locale", hourCycle: null }), null);
  assert.equal(systemLocaleTag({ locale: "en-AU", hourCycle: null }), "en-AU");
  // nothing to apply leaves the built-ins untouched
  const formatter = Intl.DateTimeFormat;
  applySystemDateFormat(undefined)();
  assert.equal(Intl.DateTimeFormat, formatter);

  const restore = applySystemDateFormat({ locale: "en-AU", hourCycle: "h23" });
  try {
    // every way the app formats with the default locale: undefined, an empty list, and no arguments
    assert.equal(moment.toLocaleDateString(), "25/11/2026");
    assert.equal(
      moment.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }),
      "25 Nov 2026",
    );
    assert.equal(moment.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), "15:04");
    assert.equal(moment.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }), "25 Nov 2026, 15:04");
    assert.equal(new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(moment), "15:04");
    assert.equal(new Intl.DateTimeFormat([], { dateStyle: "short" }).format(moment), "25/11/26");
    // called without `new`, as the calendar does for the timezone
    assert.equal(Intl.DateTimeFormat().resolvedOptions().locale, "en-AU-u-hc-h23");
    assert.ok(new Intl.DateTimeFormat() instanceof Intl.DateTimeFormat);
    assert.deepEqual(Intl.DateTimeFormat.supportedLocalesOf(["en-AU"]), ["en-AU"]);
    // a call that names its locale or its clock keeps it
    assert.equal(moment.toLocaleString("en-US"), native.us);
    assert.match(moment.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: true }), afternoon);
  } finally {
    restore();
  }
  assert.equal(Intl.DateTimeFormat, formatter);
  assert.equal(moment.toLocaleString(), native.default);

  // without a chosen clock, the region's own is used
  const restoreRegion = applySystemDateFormat({ locale: "en-AU", hourCycle: null });
  try {
    assert.equal(moment.toLocaleDateString(), native.date);
    assert.match(moment.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), afternoon);
  } finally {
    restoreRegion();
  }
});
// ---- local control (Stream Deck Control): what the page reports, and how it decides commands ----

const voiceChannel = (id: number, serverId: number, fields: Record<string, unknown> = {}) =>
  ({ id, serverId, name: `Voice ${id}`, type: "SERVER_VOICE", position: 0, categoryId: null, ...fields }) as never;
const mayAll = () => true;

test("the call bar's answers about a call are worked out in one place, for the bar and for local control", () => {
  // there is a call to show while connected, joining, or finding its way back
  const none = { connectedChannelId: null, isConnected: false, isLoading: false, connectionState: "disconnected" };
  assert.equal(hasCall(none), false);
  assert.equal(hasCall({ ...none, isLoading: true }), false, "a first join has no channel until its token arrives");
  assert.equal(hasCall({ ...none, connectedChannelId: 12 }), false);
  assert.equal(hasCall({ ...none, connectedChannelId: 12, connectionState: "connecting" }), true);
  assert.equal(hasCall({ ...none, connectedChannelId: 12, isLoading: true }), true);
  assert.equal(hasCall({ ...none, connectedChannelId: 12, isConnected: true, connectionState: "connected" }), true);

  assert.equal(callStatus(true, "connected"), "connected");
  assert.equal(callStatus(false, "reconnecting"), "reconnecting");
  assert.equal(callStatus(false, "connecting"), "connecting");
  assert.equal(callStatus(false, "disconnected"), "connecting");

  // a channel's name; for a private call its title, else the people in it
  assert.equal(callName(voiceChannel(12, 1, { name: "Gaming Lounge" }), 5), "Gaming Lounge");
  const direct = {
    id: 40,
    type: "PRIVATE",
    name: null,
    members: [
      { userId: 5, user: { username: "me" } },
      { userId: 6, user: { username: "alice", displayName: "Alice" } },
      { userId: 7, user: { username: "bob" } },
    ],
  } as never;
  assert.equal(callName(direct, 5), "Alice, bob");
  assert.equal(callName({ id: 41, type: "PRIVATE", name: "Raid night", members: [] } as never, 5), "Raid night");
  assert.equal(callName({ id: 42, type: "PRIVATE", name: "", members: [] } as never, 5), "Private call");
  assert.equal(callName(undefined, 5), undefined);
  assert.equal(callTitle("Gaming Lounge", "Old name", "room-1"), "Gaming Lounge");
  assert.equal(callTitle(undefined, "Old name", "room-1"), "Old name");
  assert.equal(callTitle(undefined, null, "room-1"), "room-1");
  assert.equal(callTitle(undefined, null, null), "Voice call");

  // the soundboard: a server voice channel's, usable with speak and use_soundboard in it, in a connected call
  const asked: string[] = [];
  const has = (granted: string[]) => (permission: string, channelId: number) => {
    asked.push(`${permission}:${channelId}`);
    return granted.includes(permission);
  };
  assert.deepEqual(callSoundboard(voiceChannel(12, 1), has(["speak", "use_soundboard"])), {
    channelId: 12,
    serverId: 1,
    allowed: true,
  });
  assert.deepEqual(asked, ["speak:12", "use_soundboard:12"]);
  assert.equal(callSoundboard(voiceChannel(12, 1), has(["speak"]))?.allowed, false);
  assert.equal(callSoundboard(voiceChannel(12, 1), has(["use_soundboard"]))?.allowed, false);
  assert.equal(callSoundboard(direct, mayAll), null, "a private call has no soundboard");
  assert.equal(callSoundboard({ id: 13, serverId: 1, type: "SERVER_TEXT" } as never, mayAll), null);
  assert.equal(callSoundboard(undefined, mayAll), null);

  const allowed = { channelId: 12, serverId: 1, allowed: true };
  assert.equal(canUseCallSoundboard(allowed, true), true);
  assert.equal(canUseCallSoundboard(allowed, false), false, "not while the call is still connecting");
  assert.equal(canUseCallSoundboard({ ...allowed, allowed: false }, true), false);
  assert.equal(canUseCallSoundboard(null, true), false);
});

test("the taskbar badge and local control are given the same two counts, both zero while signed out", () => {
  assert.deepEqual(badgeCounts(true, 9, 2, { 1: 3, 2: 0, 7: 1 }), { unread: 9, mentions: 6 });
  assert.deepEqual(badgeCounts(true, 0, 0, {}), { unread: 0, mentions: 0 });
  assert.deepEqual(badgeCounts(false, 9, 2, { 1: 3 }), { unread: 0, mentions: 0 });
});

test("the state local control reports is the call bar's, and exactly the signed-out one while nobody is signed in", () => {
  const inCall = { channelId: 12, title: "Gaming Lounge", serverId: 1, serverName: "Refract HQ", status: "connected" };
  const inputs: StateInputs = {
    signedIn: true,
    call: inCall as StateInputs["call"],
    microphoneEnabled: true,
    deafened: false,
    screenSharing: false,
    cameraEnabled: false,
    inputMode: "voiceActivity",
    activeHolds: { talk: false, mute: false },
    clientHolds: { talk: false, mute: false },
    soundboard: { channelId: 12, serverId: 1, allowed: true },
    playingSoundId: null,
    unread: 4,
    mentions: 1,
    speaking: ["a41f0c"],
  };
  assert.deepEqual(localControlState(inputs), {
    signedIn: true,
    call: { channelId: 12, channelName: "Gaming Lounge", serverId: 1, serverName: "Refract HQ", status: "connected" },
    muted: false,
    deafened: false,
    streaming: false,
    camera: false,
    inputMode: "voiceActivity",
    pushToTalkActive: false,
    pushToMuteActive: false,
    soundboard: { serverId: 1, playingSoundId: null },
    unread: 4,
    mentions: 1,
    speaking: ["a41f0c"],
  });

  // signed out: the one state the protocol gives, whatever the app still holds
  const signedOut = localControlState({ ...inputs, signedIn: false, deafened: true, playingSoundId: 7 });
  assert.equal(signedOut, SIGNED_OUT_STATE);
  assert.deepEqual(signedOut, {
    signedIn: false,
    call: null,
    muted: false,
    deafened: false,
    streaming: false,
    camera: false,
    inputMode: "voiceActivity",
    pushToTalkActive: false,
    pushToMuteActive: false,
    soundboard: null,
    unread: 0,
    mentions: 0,
    speaking: [],
  });

  // nobody is talking outside a connected call
  for (const call of [{ ...inCall, status: "connecting" }, { ...inCall, status: "reconnecting" }, null]) {
    const state = localControlState({ ...inputs, call: call as StateInputs["call"] });
    assert.deepEqual(state.speaking, [], JSON.stringify(call));
  }

  // each control follows the app's own, and none is on without a call
  const busy = localControlState({
    ...inputs,
    microphoneEnabled: false,
    deafened: true,
    screenSharing: true,
    cameraEnabled: true,
    playingSoundId: 7,
  });
  assert.deepEqual(
    [busy.muted, busy.deafened, busy.streaming, busy.camera, busy.soundboard],
    [true, true, true, true, { serverId: 1, playingSoundId: 7 }],
  );
  const idle = localControlState({
    ...inputs,
    call: null,
    microphoneEnabled: false,
    deafened: true,
    cameraEnabled: true,
  });
  assert.deepEqual(
    [idle.call, idle.muted, idle.deafened, idle.streaming, idle.camera, idle.soundboard],
    [null, false, false, false, false, null],
  );
  assert.equal(idle.inputMode, "voiceActivity", "the input mode is a setting, reported outside a call too");
  assert.deepEqual([idle.unread, idle.mentions], [4, 1]);

  // the soundboard is given exactly while the call bar's button can be used
  const soundboardOf = (changes: Record<string, unknown>) =>
    localControlState({ ...inputs, ...changes } as StateInputs).soundboard;
  assert.equal(soundboardOf({ call: { ...inCall, status: "connecting" } }), null);
  assert.equal(soundboardOf({ call: { ...inCall, status: "reconnecting" } }), null);
  assert.equal(soundboardOf({ soundboard: { ...inputs.soundboard!, allowed: false } }), null, "no use_soundboard here");
  assert.equal(soundboardOf({ soundboard: null, call: { ...inCall, serverId: null, serverName: null } }), null);
  assert.equal(soundboardOf({ soundboard: { ...inputs.soundboard!, serverId: 2 } }), null, "another call's soundboard");
  // a private call has no server, and no server's name
  assert.deepEqual(
    localControlState({
      ...inputs,
      soundboard: null,
      call: { ...inCall, serverId: null, serverName: "Leaked" } as StateInputs["call"],
    }).call,
    { channelId: 12, channelName: "Gaming Lounge", serverId: null, serverName: null, status: "connected" },
  );

  // a hold shows while the bound key or a client has it down, in a connected call in its own input mode
  const holds = (changes: Record<string, unknown>) => {
    const state = localControlState({ ...inputs, ...changes } as StateInputs);
    return [state.pushToTalkActive, state.pushToMuteActive];
  };
  const talk = { talk: true, mute: false };
  const mute = { talk: false, mute: true };
  assert.deepEqual(holds({ activeHolds: mute }), [false, true], "the keyboard's key lights a client's too");
  assert.deepEqual(holds({ clientHolds: mute }), [false, true]);
  assert.deepEqual(holds({ clientHolds: mute, microphoneEnabled: false }), [false, true], "held while still muted");
  assert.deepEqual(holds({ clientHolds: talk, activeHolds: talk }), [false, false], "push to talk is the other mode");
  assert.deepEqual(holds({ inputMode: "pushToTalk", clientHolds: talk }), [true, false]);
  assert.deepEqual(holds({ inputMode: "pushToTalk", activeHolds: talk }), [true, false]);
  assert.deepEqual(holds({ inputMode: "pushToTalk", activeHolds: mute, clientHolds: mute }), [false, false]);
  assert.deepEqual(holds({ inputMode: "pushToTalk", clientHolds: talk, call: { ...inCall, status: "reconnecting" } }), [
    false,
    false,
  ]);
  assert.deepEqual(holds({ inputMode: "pushToTalk", clientHolds: talk, call: null }), [false, false]);
});

test("local control lists every server's voice channels as the sidebar orders them, and only ones the app would join", () => {
  const servers = [
    { id: 2, name: "Friends", icon: "not reported" },
    { id: 1, name: "Refract HQ" },
    { id: 3, name: "Not read yet" },
  ];
  const layouts: Record<number, { channels: never[]; categories: never[] }> = {
    1: {
      categories: [
        { id: 20, name: "Second", position: 1 },
        { id: 10, name: "Voice Channels", position: 0 },
      ] as never[],
      channels: [
        voiceChannel(14, 1, { name: "Late", categoryId: 20, position: 0 }),
        voiceChannel(13, 1, { name: "AFK", position: 5 }),
        voiceChannel(12, 1, { name: "Gaming Lounge", categoryId: 10, position: 1 }),
        voiceChannel(11, 1, { name: "General", categoryId: 10, position: 0 }),
        { id: 15, serverId: 1, name: "chat", type: "SERVER_TEXT", categoryId: 10, position: 0 } as never,
        voiceChannel(16, 1, { name: "Staff only", categoryId: 10, position: 2 }),
        voiceChannel(17, 1, { name: "After dark", categoryId: 20, position: 1, isNsfw: true }),
        voiceChannel(18, 1, { name: "Orphan", categoryId: 99, position: 9 }),
      ],
    },
    2: { categories: [], channels: [voiceChannel(21, 2, { name: "Hangout" })] },
  };
  const layoutOf = (serverId: number) => layouts[serverId] ?? { channels: [], categories: [] };
  const mayConnect = (channel: { id: number }) => channel.id !== 16;

  assert.deepEqual(voiceChannelList(servers, layoutOf, mayConnect, false), [
    { id: 2, name: "Friends", channels: [{ id: 21, name: "Hangout", category: null }] },
    {
      id: 1,
      name: "Refract HQ",
      channels: [
        // no category first, then each category in its order, each channel in its place
        { id: 13, name: "AFK", category: null },
        { id: 18, name: "Orphan", category: null },
        { id: 11, name: "General", category: "Voice Channels" },
        { id: 12, name: "Gaming Lounge", category: "Voice Channels" },
        { id: 14, name: "Late", category: "Second" },
      ],
    },
    // a server whose channels are not held yet is listed, with none
    { id: 3, name: "Not read yet", channels: [] },
  ]);
  // an 18+ channel only for someone who chose to skip its warning, as a click in the app
  const withNsfw = voiceChannelList(servers, layoutOf, mayConnect, true)[1].channels;
  assert.deepEqual(withNsfw.at(-1), { id: 17, name: "After dark", category: "Second" });
  assert.equal(withNsfw.length, 6);
  assert.deepEqual(voiceChannelList([], layoutOf, mayAll, true), []);
});

test("local control lists every server's sounds as its soundboard does, each under its server with its own id", () => {
  const sound = (id: number, serverId: number, name: string, fields: Record<string, unknown> = {}) =>
    ({ id, serverId, name, emoji: null, categoryId: null, createdAt: "2026-01-01T00:00:00.000Z", ...fields }) as never;
  const boards: Record<number, { sounds: never[] | null; categories: never[]; uncategorizedPosition?: number }> = {
    1: {
      categories: [
        { id: 5, name: "Memes" },
        { id: 6, name: "Music" },
      ] as never[],
      uncategorizedPosition: 1,
      sounds: [
        sound(7, 1, "Sad Trombone", { categoryId: 5, emoji: "\u{1F3BA}", createdAt: "2026-03-01T00:00:00.000Z" }),
        sound(8, 1, "airhorn", { categoryId: 5, emoji: "\u{1F4E3}", createdAt: "2026-02-01T00:00:00.000Z" }),
        sound(9, 1, "Applause", { emoji: "custom:12" }),
        sound(10, 1, "Fanfare", { categoryId: 6, emoji: "" }),
        sound(11, 1, "Lost category", { categoryId: 99 }),
      ],
    },
    // federated from another instance: it keeps that instance's ids, and its sound 7 is not the one above
    2: { categories: [], sounds: [sound(7, 2, "Ba Dum Tss", { emoji: "\u{1F941}" })] },
    3: { categories: [], sounds: [] },
    4: { categories: [], sounds: null },
  };
  const servers = [
    { id: 1, name: "Refract HQ" },
    { id: 2, name: "Federated" },
    { id: 3, name: "Empty" },
    { id: 4, name: "Loading" },
    { id: 5, name: "Not read yet" },
  ];
  const boardOf = (serverId: number) => boards[serverId];

  assert.deepEqual(soundList(servers, boardOf, "name"), [
    {
      id: 1,
      name: "Refract HQ",
      sounds: [
        // categories in the server's order with Uncategorized where it was put, each by name
        { id: 8, name: "airhorn", emoji: "\u{1F4E3}", category: "Memes" },
        { id: 7, name: "Sad Trombone", emoji: "\u{1F3BA}", category: "Memes" },
        // one of the instance's own emoji is a picture only the app has
        { id: 9, name: "Applause", emoji: null, category: null },
        { id: 11, name: "Lost category", emoji: null, category: null },
        { id: 10, name: "Fanfare", emoji: null, category: "Music" },
      ],
    },
    { id: 2, name: "Federated", sounds: [{ id: 7, name: "Ba Dum Tss", emoji: "\u{1F941}", category: null }] },
    { id: 3, name: "Empty", sounds: [] },
    // still loading, or not asked for yet: listed with none, and listed again once they arrive
    { id: 4, name: "Loading", sounds: [] },
    { id: 5, name: "Not read yet", sounds: [] },
  ]);
  // the sort this user chose for their soundboard
  assert.deepEqual(
    soundList(servers, boardOf, "newest")[0].sounds.map((each) => each.id),
    [7, 8, 9, 11, 10],
  );

  // a sound is found by its server and its id together, in that server's own list, and never by its id alone
  assert.equal(findListedSound(servers, boardOf, 1, 7)?.name, "Sad Trombone");
  assert.equal(findListedSound(servers, boardOf, 2, 7)?.name, "Ba Dum Tss");
  assert.equal(findListedSound(servers, boardOf, 2, 8), null, "sound 8 is another server's");
  assert.equal(findListedSound(servers, boardOf, 3, 7), null);
  assert.equal(findListedSound(servers, boardOf, 4, 7), null);
  assert.equal(findListedSound(servers, boardOf, 99, 7), null);
  // a soundboard still held for a server this user has since left is not one of theirs
  assert.equal(findListedSound(servers.slice(1), boardOf, 1, 7), null);
});

test("a local control command is refused as the app's own controls would refuse, in the protocol's order", () => {
  // an explicit value that already holds leaves nothing to do; a toggle always does something
  assert.equal(switchTo(true, true), null);
  assert.equal(switchTo(false, false), null);
  assert.equal(switchTo(true, false), true);
  assert.equal(switchTo(false, true), false);
  assert.equal(switchTo("toggle", false), true);
  assert.equal(switchTo("toggle", true), false);

  const call = { connected: true, serverId: 1, soundboardUsable: true };
  const here = { serverId: 1, listed: true };
  assert.equal(refusePlaySound(call, here), null);
  const error = (...args: Parameters<typeof refusePlaySound>) => {
    const answer = refusePlaySound(...args);
    return answer && !answer.ok ? answer.error : null;
  };
  // no connected call comes first, whatever was named
  assert.equal(error({ ...call, connected: false }, here), "not_in_call");
  assert.equal(
    error({ connected: false, serverId: null, soundboardUsable: false }, { serverId: 9, listed: false }),
    "not_in_call",
  );
  // then a server and sound that are not listed together, before where the call is
  assert.equal(error(call, { serverId: 1, listed: false }), "unknown_sound");
  assert.equal(error(call, { serverId: 9, listed: false }), "unknown_sound");
  assert.equal(error({ ...call, soundboardUsable: false }, { serverId: 2, listed: false }), "unknown_sound");
  // then a call in another server, a private call being in none
  assert.equal(error(call, { serverId: 2, listed: true }), "wrong_server");
  assert.equal(error({ ...call, serverId: null, soundboardUsable: false }, here), "wrong_server");
  assert.equal(error({ ...call, soundboardUsable: false }, { serverId: 2, listed: true }), "wrong_server");
  // and last a channel where this user may not use the soundboard
  assert.equal(error({ ...call, soundboardUsable: false }, here), "forbidden");
  assert.deepEqual(ACCEPTED, { ok: true });
  assert.deepEqual(refuse("failed", "why"), { ok: false, error: "failed", message: "why" });
});

test("what local control lists of servers that are not open is loaded a little at a time, and retried patiently", async () => {
  assert.deepEqual([1, 2, 3, 4].map(retryDelay), [30_000, 60_000, 120_000, 240_000]);
  assert.equal(retryDelay(40), 30 * 60_000);

  let now = 0;
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  const clock = {
    now: () => now,
    later: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  /** move time on, running what falls due, and let what that started settle */
  const advance = async (ms: number) => {
    now += ms;
    for (const timer of [...timers]) {
      if (timer.cancelled || timer.at > now) continue;
      timers.splice(timers.indexOf(timer), 1);
      timer.run();
    }
    for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  };

  const started: string[] = [];
  const finish = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  const load = (key: string) => () => {
    started.push(key);
    return new Promise<void>((resolve, reject) => finish.set(key, { resolve, reject }));
  };
  let retries = 0;
  const loads = new PacedLoads({ atOnce: 2, burst: 3, everyMs: 2000, onRetry: () => retries++, clock });

  for (const key of ["a", "b", "c", "d", "e"]) loads.want(key, load(key));
  // asking again for what is waiting or running changes nothing
  loads.want("a", load("a"));
  loads.want("d", load("d"));
  await advance(0);
  assert.deepEqual(started, ["a", "b"], "two at a time");
  finish.get("a")!.resolve();
  await advance(0);
  assert.deepEqual(started, ["a", "b", "c"], "the first three start straight away");
  finish.get("b")!.resolve();
  finish.get("c")!.resolve();
  await advance(0);
  assert.deepEqual(started, ["a", "b", "c"], "then the rest are spaced out");
  await advance(1999);
  assert.deepEqual(started, ["a", "b", "c"]);
  await advance(1);
  assert.deepEqual(started, ["a", "b", "c", "d"]);
  await advance(2000);
  assert.deepEqual(started, ["a", "b", "c", "d", "e"], "one more every two seconds, though d is still loading");

  // one that fails waits before it may be asked for again, longer each time
  finish.get("d")!.reject(new Error("offline"));
  finish.get("e")!.resolve();
  await advance(0);
  loads.want("d", load("d"));
  await advance(10_000);
  assert.deepEqual(started.filter((key) => key === "d").length, 1, "not while it is backing off");
  assert.equal(retries, 0);
  await advance(20_000);
  assert.equal(retries, 1, "says when it may be asked for again");
  loads.want("d", load("d"));
  await advance(0);
  assert.equal(started.filter((key) => key === "d").length, 2);
  finish.get("d")!.reject(new Error("still offline"));
  await advance(0);
  await advance(30_000);
  loads.want("d", load("d"));
  await advance(0);
  assert.equal(started.filter((key) => key === "d").length, 2, "the second wait is twice the first");
  await advance(30_000);
  assert.equal(retries, 2);
  loads.want("d", load("d"));
  await advance(0);
  assert.equal(started.filter((key) => key === "d").length, 3);
  // loaded at last, it is forgotten: a later need is met at once
  finish.get("d")!.resolve();
  await advance(0);
  loads.want("d", load("d"));
  await advance(0);
  assert.equal(started.filter((key) => key === "d").length, 4);

  // stopped (local control switched off): nothing more starts, and nothing more is heard
  loads.want("f", load("f"));
  loads.stop();
  loads.want("g", load("g"));
  finish.get("d")!.reject(new Error("too late"));
  await advance(60 * 60_000);
  assert.equal(started.includes("g"), false);
  assert.equal(retries, 2);
});

test("a hold from outside the app is only known to the page while local control is on", () => {
  let changes = 0;
  const stop = localControlLink.subscribe(() => changes++);
  try {
    assert.equal(localControlLink.isEnabled(), false);
    assert.deepEqual(localControlLink.clientHolds(), { talk: false, mute: false });
    // off, as in a browser or with the setting off: a hold is not taken
    localControlLink.setClientHolds({ talk: true, mute: true });
    assert.deepEqual(localControlLink.clientHolds(), { talk: false, mute: false });
    assert.equal(changes, 0);

    localControlLink.setEnabled(true);
    localControlLink.setEnabled(true);
    assert.equal(changes, 1);
    localControlLink.setClientHolds({ talk: true, mute: false });
    const held = localControlLink.clientHolds();
    assert.deepEqual(held, { talk: true, mute: false });
    // the same again changes nothing, and readers keep the same object
    localControlLink.setClientHolds({ talk: true, mute: false });
    assert.equal(localControlLink.clientHolds(), held);
    assert.equal(changes, 2);
    // only true is a hold
    localControlLink.setClientHolds({ talk: "yes", mute: 1 } as never);
    assert.deepEqual(localControlLink.clientHolds(), { talk: false, mute: false });

    // switched off with something held: it is let go with it
    localControlLink.setClientHolds({ talk: false, mute: true });
    localControlLink.setEnabled(false);
    assert.deepEqual(localControlLink.clientHolds(), { talk: false, mute: false });
    localControlLink.setEnabled(true);
    localControlLink.setClientHolds({ talk: true, mute: false });
    localControlLink.reset();
    assert.equal(localControlLink.isEnabled(), false);
    assert.deepEqual(localControlLink.clientHolds(), { talk: false, mute: false });

    // what the call's microphone says is in effect, whoever holds it
    localControlLink.setActiveHold("talk", true);
    localControlLink.setActiveHold("talk", true);
    assert.deepEqual(localControlLink.activeHolds(), { talk: true, mute: false });
    localControlLink.setActiveHold("talk", false);
    assert.deepEqual(localControlLink.activeHolds(), { talk: false, mute: false });
  } finally {
    stop();
    localControlLink.reset();
  }
});

test("the newest unread conversation can be asked for from outside the shell, and is opened once the shell is there", () => {
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    let opened = 0;
    // no shell yet, as while the app is still starting: remembered for it
    assert.equal(openLatestUnread(), false);
    now += 2000;
    const leave = setLatestUnreadHandler(() => opened++);
    assert.equal(opened, 1, "opened as soon as the shell is up");
    assert.equal(openLatestUnread(), true);
    assert.equal(opened, 2);
    leave();
    // the shell that replaced it is not undone by the old one leaving
    const stay = setLatestUnreadHandler(() => opened++);
    leave();
    assert.equal(openLatestUnread(), true);
    assert.equal(opened, 3);
    stay();

    // asked for long before a shell arrives, it is no longer wanted
    assert.equal(openLatestUnread(), false);
    now += 60_000;
    setLatestUnreadHandler(() => opened++)();
    assert.equal(opened, 3);
  } finally {
    Date.now = realNow;
  }
});

/** what the notifications key opens, from conversations and server channels each with a message at `at` minutes */
function latestUnreadOf({
  conversations = [],
  serverChannels = [],
  onScreen = [],
  muted = [],
  callServerId = null,
}: {
  conversations?: { id: number; at: number; members?: number; unread?: number; mentions?: number; hidden?: boolean }[];
  serverChannels?: { id: number; serverId: number; at: number; unread?: number; mentions?: number }[];
  onScreen?: number[];
  muted?: number[];
  callServerId?: number | null;
}) {
  const minute = (at: number) => new Date(Date.UTC(2026, 10, 26, 12, at)).toISOString();
  const unreadByChannel: Record<number, number> = {};
  const mentionsByChannel: Record<number, number> = {};
  for (const item of [...conversations, ...serverChannels]) {
    unreadByChannel[item.id] = item.unread ?? 1;
    mentionsByChannel[item.id] = item.mentions ?? 0;
  }
  const result = latestUnread({
    conversations: conversations.map(
      (item) =>
        ({
          id: item.id,
          lastMessageAt: minute(item.at),
          hiddenAt: item.hidden ? minute(0) : null,
          members: Array.from({ length: item.members ?? 2 }, (_, index) => ({ userId: index + 1 })),
        }) as unknown as IChannel,
    ),
    servers: [1, 2, 3].map((id) => ({ id, name: `Server ${id}` }) as unknown as Omit<IServer, "members">),
    sources: serverChannels.map((item) => ({
      channelId: item.id,
      serverId: item.serverId,
      lastMessageAt: minute(item.at),
      lastMessageId: item.at,
    })),
    loadedChannels: [],
    unreadByChannel,
    mentionsByChannel,
    unreadByServer: {},
    mentionsByServer: {},
    isMuted: (channelId) => muted.includes(channelId),
    onScreen: (channelId) => onScreen.includes(channelId),
    callServerId,
  });
  if (result?.kind !== "server") return result;
  const { server, channelId, unreadSources } = result.notification;
  return { server: server.id, channelId, servers: [...new Set(unreadSources.map((source) => source.serverId))] };
}

test("the notifications key opens the newest direct message or group before any server channel", () => {
  const dm = { id: 10, at: 5 };
  const group = { id: 11, at: 7, members: 4 };
  const channel = { id: 50, serverId: 1, at: 30 };
  // a group counts, though the dock gives only one-to-one messages a button: the key's count includes it
  assert.deepEqual(latestUnreadOf({ conversations: [dm, group], serverChannels: [channel] }), {
    kind: "conversation",
    channelId: 11,
  });
  assert.deepEqual(latestUnreadOf({ conversations: [{ ...dm, at: 9 }, group], serverChannels: [channel] }), {
    kind: "conversation",
    channelId: 10,
  });
  // a mention alone is something unread too, and the same moment goes to the newer conversation
  assert.deepEqual(latestUnreadOf({ conversations: [{ ...dm, at: 7, unread: 0, mentions: 1 }, group] }), {
    kind: "conversation",
    channelId: 11,
  });
  assert.deepEqual(
    latestUnreadOf({
      conversations: [
        { ...dm, at: 7, unread: 0, mentions: 1 },
        { ...group, id: 9 },
      ],
    }),
    {
      kind: "conversation",
      channelId: 10,
    },
  );

  // the newest unread server channel across every server, then the next as each is read
  const older = { id: 60, serverId: 2, at: 20 };
  assert.deepEqual(latestUnreadOf({ conversations: [{ ...dm, unread: 0 }], serverChannels: [older, channel] }), {
    server: 1,
    channelId: 50,
    servers: [1, 2],
  });
  assert.deepEqual(latestUnreadOf({ serverChannels: [older, { ...channel, unread: 0 }] }), {
    server: 2,
    channelId: 60,
    servers: [2],
  });

  // nothing unread anywhere: nothing to open, and the window only comes forward
  assert.equal(
    latestUnreadOf({ conversations: [{ ...dm, unread: 0 }], serverChannels: [{ ...channel, unread: 0 }] }),
    null,
  );
  assert.equal(latestUnreadOf({}), null);
});

test("the notifications key leaves out hidden, muted and on-screen conversations, as the counts it shows do", () => {
  const dm = { id: 10, at: 5 };
  const newer = { id: 12, at: 8 };
  const channel = { id: 50, serverId: 1, at: 30 };
  const older = { id: 60, serverId: 2, at: 20 };

  // a hidden conversation's count is not shown anywhere; a muted one's comes zeroed, so it has nothing unread
  assert.deepEqual(latestUnreadOf({ conversations: [dm, { ...newer, hidden: true }] }), {
    kind: "conversation",
    channelId: 10,
  });
  assert.deepEqual(
    latestUnreadOf({
      conversations: [
        { ...dm, unread: 0 },
        { ...newer, hidden: true },
      ],
      serverChannels: [older],
    }),
    {
      server: 2,
      channelId: 60,
      servers: [2],
    },
  );
  // a muted server channel is not counted, so the next one is opened, or none
  assert.deepEqual(latestUnreadOf({ serverChannels: [older, channel], muted: [50] }), {
    server: 2,
    channelId: 60,
    servers: [2],
  });
  assert.equal(latestUnreadOf({ serverChannels: [older, channel], muted: [50, 60] }), null);

  // the conversation on screen, in either pane, is read as it shows its messages: the next one is opened
  assert.deepEqual(latestUnreadOf({ conversations: [dm, newer], onScreen: [12] }), {
    kind: "conversation",
    channelId: 10,
  });
  assert.deepEqual(latestUnreadOf({ conversations: [newer], serverChannels: [older, channel], onScreen: [12, 50] }), {
    server: 2,
    channelId: 60,
    servers: [2],
  });
  assert.equal(latestUnreadOf({ conversations: [newer], serverChannels: [channel], onScreen: [12, 50] }), null);
});

test("the notifications key opens a server channel as the dock button that shows it would", () => {
  const callServer = { id: 50, serverId: 1, at: 10 };
  const other = { id: 60, serverId: 2, at: 20 };
  const third = { id: 70, serverId: 3, at: 5 };
  // the call's server has a button of its own: the newest elsewhere opens as the button for every other server,
  // whose servers it dismisses, and the call's server keeps its count
  assert.deepEqual(latestUnreadOf({ serverChannels: [callServer, other, third], callServerId: 1 }), {
    server: 2,
    channelId: 60,
    servers: [2, 3],
  });
  // the call's server included: newest there, it opens as that server's own button, which dismisses only it
  assert.deepEqual(latestUnreadOf({ serverChannels: [{ ...callServer, at: 40 }, other, third], callServerId: 1 }), {
    server: 1,
    channelId: 50,
    servers: [1],
  });
  // outside a call there is one button for every server
  assert.deepEqual(latestUnreadOf({ serverChannels: [callServer, other, third] }), {
    server: 2,
    channelId: 60,
    servers: [2, 1, 3],
  });
});

test("local control lists the call's people as the sidebar does, each by an id of their own for the call", () => {
  const person = (identity: string, changes: Partial<CallPersonInput> = {}): CallPersonInput => ({
    identity,
    userId: undefined,
    name: identity,
    isLocal: false,
    speaking: false,
    ...changes,
  });
  const icon = (url: string) => ({ url }) as PictureOwner["icon"];
  const users = new Map<number, PictureOwner>([
    [1, { icon: icon("/media/alice.png"), avatarShape: "hexagon" }],
    [2, { icon: null, avatarShape: null }],
    [3, { icon: icon("/media/bob.webm"), avatarShape: "constructor" as never }],
  ]);
  const stillOf = (media: PictureOwner["icon"] | null) =>
    media?.url ? (media.url.endsWith(".webm") ? "/media/bob-poster.png" : media.url) : null;
  const alice = person("user:a.example:1", { userId: 1, name: "Alice" });
  const me = person("user:a.example:2", { userId: 2, name: "Celzor", isLocal: true });
  const bob = person("user:b.example:3", { userId: 3, name: "Bob" });
  const stranger = person("user:c.example:4", { name: "stranger" });

  const roster = callRoster([alice, me, bob, stranger], null, (id) => users.get(id), stillOf);
  assert.deepEqual(roster, [
    { id: "user:a.example:1", name: "Alice", self: false, shape: "hexagon", picture: "/media/alice.png" },
    { id: "user:a.example:2", name: "Celzor", self: true, shape: "circle", picture: null },
    // a shape the app does not draw is a circle; a video's picture is its still
    { id: "user:b.example:3", name: "Bob", self: false, shape: "circle", picture: "/media/bob-poster.png" },
    // someone not known yet has no picture, until they are
    { id: "user:c.example:4", name: "stranger", self: false, shape: "circle", picture: null },
  ]);

  // whoever is in the call's activity comes first, as the sidebar lists them
  assert.deepEqual(
    callRoster([alice, me, bob, stranger], [3, 2], (id) => users.get(id), stillOf).map((each) => each.name),
    ["Celzor", "Bob", "Alice", "stranger"],
  );
  assert.deepEqual(
    callRoster([alice, me], [], (id) => users.get(id), stillOf).map((each) => each.name),
    ["Alice", "Celzor"],
  );

  // the id is the voice identity, which is the user guid and lasts through a reconnect; one too long for the
  // protocol, from an instance with a long name, is a digest of it that no guid can be taken for
  assert.equal(personId("user:a.example:1"), "user:a.example:1");
  const longGuid = `user:${"chat.a-community-with-a-long-name.example"}:0f8fad5b-d9cb-469f-a165-70867728950e`;
  assert.ok(longGuid.length > MAX_PERSON_ID_LENGTH);
  const longId = personId(longGuid);
  assert.match(longId, /^~[0-9a-f]{16}$/);
  assert.equal(personId(longGuid), longId, "the same for as long as they are in the call");
  assert.notEqual(personId(`${longGuid.slice(0, -1)}f`), longId);
  assert.equal(personId("i".repeat(MAX_PERSON_ID_LENGTH)), "i".repeat(MAX_PERSON_ID_LENGTH));
  assert.equal(callRoster([person(longGuid)], null, () => undefined, stillOf)[0].id, longId);

  // talking changes nothing about who is listed, so the roster is the same and nothing is sent again
  const talking = callRoster([{ ...alice, speaking: true }, me, bob, stranger], null, (id) => users.get(id), stillOf);
  assert.equal(sameRoster(roster, talking), true);
  for (const changed of [
    callRoster([alice, me, bob], null, (id) => users.get(id), stillOf),
    callRoster([me, alice, bob, stranger], null, (id) => users.get(id), stillOf),
    callRoster([{ ...alice, name: "Alicia" }, me, bob, stranger], null, (id) => users.get(id), stillOf),
    callRoster(
      [alice, me, bob, stranger],
      null,
      (id) => (id === 1 ? { ...users.get(1), avatarShape: "square" } : users.get(id)),
      stillOf,
    ),
    callRoster(
      [alice, me, bob, stranger],
      null,
      (id) => (id === 1 ? { ...users.get(1), icon: icon("/media/new.png") } : users.get(id)),
      stillOf,
    ),
  ]) {
    assert.equal(sameRoster(roster, changed), false);
  }

  // who is talking, by the ids listed and in their order; nobody when nobody is listed
  const speaking = [
    { ...alice, speaking: true },
    me,
    { ...bob, speaking: true },
    stranger,
    person("user:d.example:5", { speaking: true }),
  ];
  const inActivity = callRoster([alice, me, bob, stranger], [3], (id) => users.get(id), stillOf);
  assert.deepEqual(speakingIds(inActivity, speaking), ["user:b.example:3", "user:a.example:1"]);
  assert.deepEqual(speakingIds(roster, [alice, me, bob]), []);
  assert.deepEqual(speakingIds([], speaking), []);
  assert.deepEqual(
    speakingIds(
      callRoster([person(longGuid, { speaking: true })], null, () => undefined, stillOf),
      [person(longGuid, { speaking: true })],
    ),
    [longId],
  );

  // the people message: the roster with each picture once it has been made, and nothing else of anyone
  assert.deepEqual(
    listedPeople(roster, (picture, shape) =>
      picture === "/media/alice.png" && shape === "hexagon" ? "data:image/png;base64,QUJD" : null,
    ),
    [
      { id: "user:a.example:1", name: "Alice", self: false, shape: "hexagon", avatar: "data:image/png;base64,QUJD" },
      { id: "user:a.example:2", name: "Celzor", self: true, shape: "circle", avatar: null },
      { id: "user:b.example:3", name: "Bob", self: false, shape: "circle", avatar: null },
      { id: "user:c.example:4", name: "stranger", self: false, shape: "circle", avatar: null },
    ],
  );
});

test("each picture local control sends is made once for its picture and shape, and forgotten with its person", async () => {
  const made: string[] = [];
  const pending = new Map<string, (avatar: string | null) => void>();
  const aborted: string[] = [];
  let changes = 0;
  const timers: (() => void)[] = [];
  const stills = new AvatarStills({
    make: (picture, shape, signal) => {
      const key = `${shape} ${picture}`;
      made.push(key);
      signal.addEventListener("abort", () => aborted.push(key));
      return new Promise((resolve) => pending.set(key, resolve));
    },
    onChange: () => changes++,
    atOnce: 2,
    clock: {
      now: () => 0,
      later: (run) => {
        timers.push(run);
        return () => timers.splice(timers.indexOf(run), 1);
      },
    },
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const finish = async (key: string, avatar: string | null) => {
    pending.get(key)!(avatar);
    pending.delete(key);
    await flush();
  };
  const ring = () => timers.splice(0).forEach((run) => run());

  // two at a time; none until it is made
  stills.keep([
    { picture: "/a.png", shape: "circle" },
    { picture: "/b.png", shape: "circle" },
    { picture: "/a.png", shape: "hexagon" },
  ]);
  await flush();
  assert.deepEqual(made, ["circle /a.png", "circle /b.png"]);
  assert.equal(stills.get("/a.png", "circle"), null);

  // made: kept, and said once for those made close together
  await finish("circle /a.png", "data:image/png;base64,AAAA");
  await finish("circle /b.png", "data:image/png;base64,BBBB");
  assert.deepEqual(made, ["circle /a.png", "circle /b.png", "hexagon /a.png"]);
  assert.equal(stills.get("/a.png", "circle"), "data:image/png;base64,AAAA");
  assert.equal(stills.get("/a.png", "hexagon"), null, "the same picture in another shape is made apart");
  assert.equal(changes, 0);
  ring();
  assert.equal(changes, 1);

  // asked for again, as with every report: nothing is made again
  stills.keep([
    { picture: "/a.png", shape: "circle" },
    { picture: "/b.png", shape: "circle" },
    { picture: "/a.png", shape: "hexagon" },
  ]);
  await flush();
  assert.equal(made.length, 3);

  // one that cannot be made is none, said nothing of, and not tried again while it is wanted
  await finish("hexagon /a.png", null);
  ring();
  assert.equal(changes, 1);
  stills.keep([
    { picture: "/a.png", shape: "circle" },
    { picture: "/a.png", shape: "hexagon" },
  ]);
  await flush();
  assert.equal(made.length, 3);
  assert.equal(stills.get("/a.png", "hexagon"), null);

  // someone leaves: their picture is forgotten, and made again should they come back
  assert.equal(stills.get("/b.png", "circle"), null, "/b.png left the call with its person");
  stills.keep([{ picture: "/b.png", shape: "circle" }]);
  await flush();
  assert.deepEqual(made.slice(3), ["circle /b.png"]);
  assert.equal(stills.get("/a.png", "circle"), null);

  // one still being made when its person leaves is abandoned, and what it makes is not kept
  stills.keep([]);
  assert.deepEqual(aborted, ["circle /b.png"]);
  await finish("circle /b.png", "data:image/png;base64,LATE");
  assert.equal(stills.get("/b.png", "circle"), null);

  // stopped: nothing more is made or said
  stills.keep([{ picture: "/c.png", shape: "square" }]);
  await flush();
  stills.stop();
  assert.ok(aborted.includes("square /c.png"));
  await finish("square /c.png", "data:image/png;base64,CCCC");
  ring();
  stills.keep([{ picture: "/d.png", shape: "square" }]);
  await flush();
  assert.equal(made.includes("square /d.png"), false);
  assert.equal(stills.get("/c.png", "square"), null);
  assert.equal(changes, 1);
});

test("a picture is drawn to cover the 96 pixel square, centred, as the avatar's object-cover does", () => {
  assert.equal(AVATAR_STILL_SIZE, 96);
  assert.deepEqual(coverRect(512, 512, 96), { x: 0, y: 0, width: 96, height: 96 });
  assert.deepEqual(coverRect(48, 48, 96), { x: 0, y: 0, width: 96, height: 96 });
  // wider than tall: the height fills, the sides are cut evenly
  assert.deepEqual(coverRect(400, 200, 96), { x: -48, y: 0, width: 192, height: 96 });
  // taller than wide: the width fills
  assert.deepEqual(coverRect(100, 300, 96), { x: 0, y: -96, width: 96, height: 288 });
});

test("local control is only offered by a desktop build that has all of it", () => {
  const saved = Reflect.get(globalThis, "window");
  const bridge = {
    isElectron: true,
    getLocalControl: async () => true,
    setLocalControl: async (enabled: boolean) => enabled,
    onLocalControl: () => () => {},
    reportLocalControl: () => {},
    onLocalControlCommand: () => () => {},
    answerLocalControl: () => {},
    onLocalControlHolds: () => () => {},
  };
  try {
    Reflect.deleteProperty(globalThis, "window");
    assert.equal(electronAPI.hasLocalControl(), false, "not where there is no window at all");
    Object.assign(globalThis, { window: {} });
    assert.equal(electronAPI.hasLocalControl(), false, "never in a browser");
    Object.assign(globalThis, { window: { electronAPI: { isElectron: true } } });
    assert.equal(electronAPI.hasLocalControl(), false, "an older desktop build, loaded with a newer page");
    for (const missing of Object.keys(bridge).filter((key) => key !== "isElectron")) {
      Object.assign(globalThis, { window: { electronAPI: { ...bridge, [missing]: undefined } } });
      assert.equal(electronAPI.hasLocalControl(), false, missing);
    }
    Object.assign(globalThis, { window: { electronAPI: bridge } });
    assert.equal(electronAPI.hasLocalControl(), true);

    // the people in the call only to a build that takes them: an older one would drop them
    assert.equal(electronAPI.hasLocalControlPeople(), false, "a build from before people were reported");
    const reports = (localControlReports: unknown) =>
      Object.assign(globalThis, { window: { electronAPI: { ...bridge, localControlReports } } });
    reports(["state", "channels", "sounds"]);
    assert.equal(electronAPI.hasLocalControlPeople(), false);
    reports("people");
    assert.equal(electronAPI.hasLocalControlPeople(), false);
    reports(["state", "channels", "sounds", "people"]);
    assert.equal(electronAPI.hasLocalControlPeople(), true);
    Object.assign(globalThis, {
      window: { electronAPI: { ...bridge, localControlReports: ["people"], reportLocalControl: undefined } },
    });
    assert.equal(electronAPI.hasLocalControlPeople(), false, "not without local control itself");
    Object.assign(globalThis, { window: { electronAPI: bridge } });

    // a command is handed on only as a checked one: a number to answer by, and an action
    const handed: unknown[] = [];
    let deliver: (request: unknown) => void = () => {};
    Object.assign(globalThis, {
      window: {
        electronAPI: {
          ...bridge,
          onLocalControlCommand: (callback: typeof deliver) => ((deliver = callback), () => {}),
        },
      },
    });
    electronAPI.onLocalControlCommand((requestId, command) => handed.push([requestId, command]));
    deliver({ requestId: 4, command: { action: "leaveCall" } });
    deliver({ requestId: "4", command: { action: "leaveCall" } });
    deliver({ requestId: 5, command: null });
    deliver({ requestId: 6, command: { action: 7 } });
    assert.deepEqual(handed, [[4, { action: "leaveCall" }]]);
  } finally {
    if (saved === undefined) Reflect.deleteProperty(globalThis, "window");
    else Object.assign(globalThis, { window: saved });
  }
});
