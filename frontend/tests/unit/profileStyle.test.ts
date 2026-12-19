import assert from "node:assert/strict";
import { describe, it, afterEach } from "node:test";
import {
  compileProfileStyles,
  cssUrl,
  profileCssVariables,
  profileScopeKey,
  profileStylesEnabled,
  textToneFor,
} from "../../src/lib/profileStyle.ts";
import { mergeUserRecords } from "../../src/lib/userRecords.ts";
import { DEFAULT_USER_QUERY, queryInstanceUsers } from "../../src/lib/instanceRoles.ts";
import {
  decodeConversationDrag,
  encodeConversationDrag,
  moveBeside,
  moveBy,
  SHELL_HISTORY_LIMIT,
  stepShellHistory,
  visitShellLocation,
  type ShellHistory,
  type ShellLocation,
} from "../../src/lib/shell.ts";
import { api, SocketEventType } from "@refract-chat/sdk";
import { profileStore } from "../../src/lib/stores/profileStore.ts";
import { channelMemberStore } from "../../src/lib/stores/channelMemberStore.ts";
import { conversationStore } from "../../src/lib/stores/conversationStore.ts";
import { friendStore } from "../../src/lib/stores/friendStore.ts";
import { peerStore } from "../../src/lib/stores/peerStore.ts";
import { roleStore } from "../../src/lib/stores/roleStore.ts";
import { serverMemberStore } from "../../src/lib/stores/serverMemberStore.ts";
import { serverStore } from "../../src/lib/stores/serverStore.ts";
import { selectionStore, type SelectChange } from "../../src/lib/stores/selectionStore.ts";
import { appStore } from "../../src/lib/stores/appStore.ts";
import { channelStore } from "../../src/lib/stores/channelStore.ts";
import { voiceAccessStore, VOICE_ACCESS_GRACE_MS } from "../../src/lib/stores/voiceAccessStore.ts";
import { deriveUnreadView, unreadStore } from "../../src/lib/stores/unreadStore.ts";
import { userStore } from "../../src/lib/stores/userStore.ts";
import { createKeyedStore } from "../../src/lib/stores/dataStore.ts";
import { dataStores } from "../../src/lib/stores/index.ts";
import { buildConversations, buildFriendEntries } from "../../src/components/shell/conversations.ts";
import type { IChannel, IServer, IServerMember, IServerRole, IUserFull } from "@refract-chat/sdk";

describe("profile styles", () => {
  it("shows CSS by default, with each disabled scope taking precedence", () => {
    assert.equal(profileStylesEnabled({}, 2, 1), true);
    assert.equal(profileStylesEnabled({ showProfileStyles: false }, 2, 1), false);
    assert.equal(profileStylesEnabled({ disabledProfileStylesForUsers: [2] }, 2, 1), false);
    assert.equal(profileStylesEnabled({ disabledProfileStylesForServers: [1] }, 2, 1), false);
    assert.equal(
      profileStylesEnabled(
        { showProfileStyles: false, disabledProfileStylesForUsers: [], disabledProfileStylesForServers: [] },
        2,
        1,
      ),
      false,
    );
  });

  it("limits a server exclusion to that server and a user exclusion to that user", () => {
    const preferences = { disabledProfileStylesForServers: [1], disabledProfileStylesForUsers: [2] };
    assert.equal(profileStylesEnabled(preferences, 3, 1), false);
    assert.equal(profileStylesEnabled(preferences, 3, 4), true);
    assert.equal(profileStylesEnabled(preferences, 3, null), true);
    assert.equal(profileStylesEnabled(preferences, 3), true);
    assert.equal(profileStylesEnabled(preferences, 2, 4), false);
    assert.equal(profileStylesEnabled(preferences, 2, null), false);
  });

  it("names a saved profile's scope by user, and a preview's apart from it", () => {
    assert.equal(profileScopeKey(12), "u12");
    assert.equal(profileScopeKey(12, "preview"), "preview-12");
  });

  it("wraps picture addresses so nothing in them can end the url()", () => {
    assert.equal(cssUrl("/api/v1/media/user_icon/media:abc"), 'url("/api/v1/media/user_icon/media:abc")');
    const hostile = 'x") ; background: red; ("\\ tab\there';
    const wrapped = cssUrl(hostile);
    assert.ok(wrapped.startsWith('url("') && wrapped.endsWith('")'));
    const inner = wrapped.slice(5, -2);
    assert.ok(!/["'\\()\s]/.test(inner), inner);
  });

  it("sets a variable only for what the profile has", () => {
    assert.deepEqual(profileCssVariables({}), {});
    assert.deepEqual(profileCssVariables({ iconUrl: "/a.png", primaryColor: "#112233" }), {
      "--profile-avatar-image": 'url("/a.png")',
      "--profile-primary": "#112233",
    });
  });

  it("picks light text on dark colours and dark text on light ones", () => {
    assert.equal(textToneFor(["#000000"]), "light");
    assert.equal(textToneFor(["#1e3a8a", "#312e81"]), "light");
    assert.equal(textToneFor(["#ffffff"]), "dark");
    assert.equal(textToneFor(["#fde68a", "#fbcfe8"]), "dark");
    assert.equal(textToneFor([null, undefined, "red"]), null);
  });

  it("compiles leniently for viewing, scoped to the profile, and reuses the result", () => {
    const source = ".profile-bio-text { color: red; background: url(x.png) } :root { color: blue }";
    const css = compileProfileStyles(source, "u7", true);
    assert.equal(css, '[data-profile-scope="u7"] .profile-bio-text { color: red; }');
    assert.equal(compileProfileStyles(source, "u7", true), css);
    assert.equal(compileProfileStyles(null, "u7", true), null);
    assert.equal(compileProfileStyles(":root { color: blue }", "u7", true), null);
  });

  it("leaves animations out for viewers who asked for less motion", () => {
    const source = ".profile { animation: spin 1s infinite; color: red } @keyframes spin { to { rotate: 1turn } }";
    assert.match(compileProfileStyles(source, "u8", true)!, /pf-u8-spin/);
    assert.equal(compileProfileStyles(source, "u8", false), '[data-profile-scope="u8"] .profile { color: red; }');
  });
});

const picture = (name: string) => ({ url: `/api/v1/media/user_icon/${name}`, filename: null });

describe("combining copies of the same user", () => {
  it("takes the name and pictures from the copy saved last, even under an older overlay", () => {
    const refreshed = {
      id: 1,
      username: "cel",
      displayName: "Cel",
      icon: picture("new"),
      banner: null,
      preferences: { theme: "dark" },
      updatedAt: "2026-09-26T10:00:00.000Z",
    };
    // the member list's copy from sign-in, which used to be spread last and win
    const signInCopy = {
      id: 1,
      username: "cel",
      displayName: null,
      icon: picture("old"),
      banner: picture("old-banner"),
      activeStatus: "online",
      statusMessage: "brb",
      updatedAt: "2026-09-26T09:00:00.000Z",
    };
    const merged = mergeUserRecords(refreshed as any, signInCopy as any) as any;
    assert.deepEqual(merged.icon, picture("new"));
    assert.equal(merged.banner, null);
    assert.equal(merged.displayName, "Cel");
    // what only the overlay knows still comes through
    assert.equal(merged.statusMessage, "brb");
    assert.deepEqual(merged.preferences, { theme: "dark" });
    assert.equal(merged.updatedAt, refreshed.updatedAt);
  });

  it("lets a newer overlay win, and a removed picture stay removed", () => {
    const stale = { id: 1, icon: picture("old"), updatedAt: "2026-09-26T09:00:00.000Z" };
    const fromSocket = { id: 1, icon: null, updatedAt: "2026-09-26T11:00:00.000Z" };
    assert.equal((mergeUserRecords(stale as any, fromSocket as any) as any).icon, null);
  });

  it("prefers the overlay when neither says when it was saved, as the spread always did", () => {
    const merged = mergeUserRecords({ id: 1, icon: picture("a") } as any, { icon: picture("b") } as any) as any;
    assert.deepEqual(merged.icon, picture("b"));
  });

  it("copes with either side missing", () => {
    const one = { id: 1, updatedAt: "2026-01-01T00:00:00.000Z" };
    assert.equal(mergeUserRecords(one as any, undefined), one);
    assert.equal(mergeUserRecords(undefined, one as any), one);
    assert.equal(mergeUserRecords(undefined, undefined), undefined);
  });

  it("keeps a newly unlocked Turbo badge when an older member snapshot is merged", () => {
    const unlocked = { id: 1, turbo: true, updatedAt: "2026-10-27T12:00:00.000Z" };
    const member = { id: 1, turbo: false, activeStatus: "online", updatedAt: "2026-10-27T11:00:00.000Z" };
    const merged = mergeUserRecords(unlocked, member);
    assert.equal(merged.turbo, true);
    assert.equal((merged as typeof member).activeStatus, "online");
  });
});

const getProfile = api.user.getProfile;

describe("profile store", () => {
  afterEach(() => {
    api.user.getProfile = getProfile;
    profileStore.clear();
  });

  it("does not trust a fetch answered before the profile was saved", async () => {
    let answer!: (value: any) => void;
    api.user.getProfile = (() => new Promise((resolve) => (answer = resolve))) as any;

    const loading = profileStore.load({ id: 7, guid: "user-7" });
    // saved while that fetch was still out: the answer will describe the old profile
    profileStore.invalidate(7);
    answer({ profile: { bio: "before the save" } });
    await loading;

    const entry = profileStore.get(7);
    assert.equal(entry?.profile?.bio, "before the save");
    assert.equal(entry?.stale, true);
    assert.equal(profileStore.needsLoad(entry), true);

    api.user.getProfile = (async () => ({ profile: { bio: "after the save" } })) as any;
    await profileStore.load({ id: 7, guid: "user-7" });
    assert.equal(profileStore.get(7)?.profile?.bio, "after the save");
    assert.equal(profileStore.get(7)?.stale, false);
  });

  it("still marks an idle entry stale, and leaves a fresh fetch trusted", async () => {
    api.user.getProfile = (async () => ({ profile: { bio: "saved" } })) as any;
    await profileStore.load({ id: 8, guid: "user-8" });
    assert.equal(profileStore.needsLoad(profileStore.get(8)), false);
    profileStore.invalidate(8);
    assert.equal(profileStore.needsLoad(profileStore.get(8)), true);
    await profileStore.load({ id: 8, guid: "user-8" });
    assert.equal(profileStore.get(8)?.stale, false);
  });

  it("does not trust an in-flight profile after all badges are invalidated", async () => {
    let answer!: (value: any) => void;
    api.user.getProfile = (() => new Promise((resolve) => (answer = resolve))) as any;
    const loading = profileStore.load({ id: 7, guid: "user-7" });
    profileStore.invalidateAll();
    answer({ profile: { bio: "before the badge change" } });
    await loading;
    assert.equal(profileStore.get(7)?.stale, true);
    assert.equal(profileStore.needsLoad(profileStore.get(7)), true);
  });

  it("an old account's completed fetch cannot remove the new account's pending fetch", async () => {
    const answers: ((value: any) => void)[] = [];
    api.user.getProfile = (() => new Promise((resolve) => answers.push(resolve))) as any;
    const oldLoading = profileStore.load({ id: 7, guid: "user-7" });
    profileStore.clear();
    const newLoading = profileStore.load({ id: 7, guid: "user-7" });
    answers[0]({ profile: { bio: "old account" } });
    await oldLoading;
    assert.equal(profileStore.load({ id: 7, guid: "user-7" }), newLoading);
    assert.equal(answers.length, 2);
    answers[1]({ profile: { bio: "new account" } });
    await newLoading;
    assert.equal(profileStore.get(7)?.profile?.bio, "new account");
  });

  it("marks a holder's profile stale for their badges, and everyone's for a badge", async () => {
    api.user.getProfile = (async () => ({ profile: { bio: "saved" } })) as any;
    await profileStore.load({ id: 7, guid: "user-7" });
    await profileStore.load({ id: 8, guid: "user-8" });
    const events = profileStore.events();

    events[SocketEventType.USER_BADGES_CHANGED]({ userId: 7 } as any);
    assert.equal(profileStore.get(7)?.stale, true);
    assert.equal(profileStore.get(8)?.stale, false);

    await profileStore.load({ id: 7, guid: "user-7" });
    events[SocketEventType.BADGE_UPDATED]({} as any);
    assert.equal(profileStore.get(7)?.stale, true);
    assert.equal(profileStore.get(8)?.stale, true);
  });

  it("marks a profile stale for its owner's public change, not for a mismatched one", async () => {
    api.user.getProfile = (async () => ({ profile: { bio: "saved" } })) as any;
    await profileStore.load({ id: 7, guid: "user-7" });
    const update = profileStore.events()[SocketEventType.USER_PROFILE_UPDATED];
    update({ userId: 7, user: { id: 8 } } as any);
    assert.equal(profileStore.get(7)?.stale, false);
    update({ userId: 7, user: { id: 7 } } as any);
    assert.equal(profileStore.get(7)?.stale, true);
  });
});

const getChannelMembers = api.channel.getChannelMembers;
const roster = (...ids: number[]) => ({ members: ids.map((id) => ({ id, username: `user${id}` }) as IUserFull) });
const rosterIds = (channelId: number) => channelMemberStore.get(channelId)?.members.map((member) => member.id);

describe("channel member store", () => {
  afterEach(() => {
    api.channel.getChannelMembers = getChannelMembers;
    channelMemberStore.clear();
  });

  it("shares one request between views and keeps the list showing while it is checked again", async () => {
    const answers: ((value: any) => void)[] = [];
    api.channel.getChannelMembers = (() => new Promise((resolve) => answers.push(resolve))) as any;
    const first = channelMemberStore.load(10);
    assert.equal(channelMemberStore.load(10), first);
    assert.equal(answers.length, 1);
    assert.equal(channelMemberStore.get(10)?.loaded, false);
    answers[0](roster(1, 2));
    await first;

    channelMemberStore.invalidate(10);
    assert.equal(channelMemberStore.needsLoad(channelMemberStore.get(10)), true);
    const again = channelMemberStore.load(10);
    assert.deepEqual(rosterIds(10), [1, 2]);
    assert.equal(channelMemberStore.get(10)?.loaded, true);
    answers[1](roster(1));
    await again;
    assert.deepEqual(rosterIds(10), [1]);
  });

  it("drops an answer from before a change once a newer request is out", async () => {
    const answers: ((value: any) => void)[] = [];
    api.channel.getChannelMembers = (() => new Promise((resolve) => answers.push(resolve))) as any;
    const before = channelMemberStore.load(10);
    channelMemberStore.invalidate(10);
    const after = channelMemberStore.load(10);
    assert.notEqual(after, before);
    answers[1](roster(1));
    await after;
    answers[0](roster(1, 2, 3));
    await before;
    assert.deepEqual(rosterIds(10), [1]);
    assert.equal(channelMemberStore.get(10)?.stale, false);
  });

  it("keeps the same list when it comes back unchanged, and empties it when the load fails", async () => {
    api.channel.getChannelMembers = (async () => roster(1, 2)) as any;
    await channelMemberStore.load(10);
    const shown = channelMemberStore.get(10)?.members;
    channelMemberStore.invalidate(10);
    await channelMemberStore.load(10);
    assert.equal(channelMemberStore.get(10)?.members, shown);

    api.channel.getChannelMembers = (async () => {
      throw { code: "forbidden" };
    }) as any;
    channelMemberStore.invalidate(10);
    await channelMemberStore.load(10);
    assert.deepEqual(rosterIds(10), []);
    assert.equal(channelMemberStore.get(10)?.loaded, true);
  });

  it("checks a list again when it comes back on screen, and on changes in its server", async () => {
    api.channel.getChannelMembers = (async () => roster(1, 2)) as any;
    await channelMemberStore.load(10);
    await channelMemberStore.load(20);
    channelMemberStore.setServer(10, 1);
    channelMemberStore.setServer(20, 2);

    const release = channelMemberStore.retain(10);
    assert.equal(channelMemberStore.get(10)?.stale, true);
    await channelMemberStore.load(10);
    // a second view of the same channel is not a reason to ask again
    const releaseSplit = channelMemberStore.retain(10);
    assert.equal(channelMemberStore.get(10)?.stale, false);

    channelMemberStore.invalidateServer(2);
    assert.equal(channelMemberStore.get(10)?.stale, false);
    assert.equal(channelMemberStore.get(20)?.stale, true);
    releaseSplit();
    release();
  });

  it("changes a call's list only for someone moved in for the call", async () => {
    api.channel.getChannelMembers = (async () => roster(1, 2)) as any;
    await channelMemberStore.load(10);

    channelMemberStore.participantJoined(10, 2);
    channelMemberStore.participantLeft(10, 2);
    channelMemberStore.roomFinished(10);
    assert.equal(channelMemberStore.get(10)?.stale, false);

    channelMemberStore.participantJoined(10, 3);
    assert.equal(channelMemberStore.get(10)?.stale, true);
    api.channel.getChannelMembers = (async () => roster(1, 2, 3)) as any;
    await channelMemberStore.load(10);
    channelMemberStore.participantLeft(10, 3);
    assert.equal(channelMemberStore.get(10)?.stale, true);
    api.channel.getChannelMembers = (async () => roster(1, 2)) as any;
    await channelMemberStore.load(10);

    channelMemberStore.participantJoined(10, 4);
    await channelMemberStore.load(10);
    // the call ending takes every access given for it
    channelMemberStore.roomFinished(10);
    assert.equal(channelMemberStore.get(10)?.stale, true);
  });

  it("an old account's answer cannot fill or end the new account's load", async () => {
    const answers: ((value: any) => void)[] = [];
    api.channel.getChannelMembers = (() => new Promise((resolve) => answers.push(resolve))) as any;
    const oldLoading = channelMemberStore.load(10);
    channelMemberStore.clear();
    const newLoading = channelMemberStore.load(10);
    answers[0](roster(1, 2));
    await oldLoading;
    assert.equal(channelMemberStore.get(10)?.loaded, false);
    assert.equal(channelMemberStore.load(10), newLoading);
    answers[1](roster(3));
    await newLoading;
    assert.deepEqual(rosterIds(10), [3]);
  });

  it("follows server and channel changes, and call joins only for someone missing from the list", async () => {
    api.channel.getChannelMembers = (async () => roster(1, 2)) as any;
    await channelMemberStore.load(10);
    await channelMemberStore.load(20);
    channelMemberStore.setServer(10, 1);
    channelMemberStore.setServer(20, 2);
    const events = channelMemberStore.events();
    const fresh = async () => {
      await channelMemberStore.load(10);
      await channelMemberStore.load(20);
    };

    events[SocketEventType.USER_PERMISSIONS_CHANGED]({ serverId: 2 });
    assert.equal(channelMemberStore.get(10)?.stale, false);
    assert.equal(channelMemberStore.get(20)?.stale, true);
    await fresh();

    events[SocketEventType.CHANNEL_MEMBER_LEFT]({ channelId: 10, userId: 2 });
    assert.equal(channelMemberStore.get(10)?.stale, true);
    await fresh();

    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({ channelId: 10, user: { id: 2 } });
    events[SocketEventType.CHANNEL_PARTICIPANT_LEFT]({ channelId: 10, userId: 2 });
    assert.equal(channelMemberStore.get(10)?.stale, false);
    events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({ channelId: 10, user: { id: 3 } });
    assert.equal(channelMemberStore.get(10)?.stale, true);
    await fresh();

    // back after a disconnect: anything could have changed
    events.connect();
    assert.equal(channelMemberStore.get(10)?.stale, true);
    assert.equal(channelMemberStore.get(20)?.stale, true);
  });
});

const getUserProfile = api.user.getUserProfile;
const known = (id: number, fields: Partial<IUserFull> = {}) =>
  ({
    id,
    guid: `user:here.example:${id}`,
    username: `user${id}`,
    icon: null,
    banner: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...fields,
  }) as IUserFull;
const status = (userId: number, activeStatus: IUserFull["activeStatus"], timestamp: number) => ({
  userId,
  activeStatus,
  statusMessage: null,
  statusEmoji: null,
  timestamp,
});

describe("user store", () => {
  const events = userStore.events();
  afterEach(() => {
    api.user.getUserProfile = getUserProfile;
    api.channel.getChannelMembers = getChannelMembers;
    channelMemberStore.clear();
    userStore.clear();
  });

  it("keeps the newest name and picture, whichever order the copies arrive in", () => {
    userStore.add([known(2, { username: "renamed", updatedAt: "2026-10-02T00:00:00.000Z" })]);
    // a server list asked for before the rename, answered after it
    userStore.add([known(2, { username: "old name" })]);
    assert.equal(userStore.get(2)?.username, "renamed");
    // a change relayed late from their home instance
    events[SocketEventType.USER_PROFILE_UPDATED]({
      userId: 2,
      user: known(2, { username: "older still", updatedAt: "2026-09-01T00:00:00.000Z" }),
    });
    assert.equal(userStore.get(2)?.username, "renamed");
    events[SocketEventType.USER_PROFILE_UPDATED]({
      userId: 2,
      user: known(2, { username: "newest", updatedAt: "2026-10-03T00:00:00.000Z" }),
    });
    assert.equal(userStore.get(2)?.username, "newest");
  });

  it("keeps private search settings out of shared profile records", () => {
    const account = { ...known(1, { activeStatus: "online" }), searchVisibility: "nobody" as const };
    userStore.add([account]);
    assert.equal(userStore.get(1)?.username, "user1");
    assert.equal("searchVisibility" in userStore.get(1)!, false);
    assert.equal(userStore.presence.get(1)?.activeStatus, "online");
    events[SocketEventType.USER_UPDATE]({ user: { ...account, searchVisibility: "mutual_servers" as const } });
    assert.equal("searchVisibility" in userStore.get(1)!, false);
  });

  it("tells no one when a list brings the same people again, and keeps status apart from records", () => {
    let records = 0;
    let statuses = 0;
    const stopRecords = userStore.subscribe(() => records++);
    const stopStatuses = userStore.presence.subscribe(() => statuses++);
    userStore.add([known(2, { activeStatus: "online" })]);
    const first = userStore.get(2);
    userStore.add([known(2, { activeStatus: "online" })]);
    assert.equal(userStore.get(2), first);
    assert.deepEqual([records, statuses], [1, 1]);

    events[SocketEventType.USER_STATUS](status(2, "idle", 1));
    assert.equal(records, 1, "a status change does not reach readers of records");
    assert.equal(statuses, 2);
    assert.equal(userStore.presence.get(2)?.activeStatus, "idle");
    assert.equal("activeStatus" in userStore.get(2)!, false, "a record keeps no status of its own");
    stopRecords();
    stopStatuses();
  });

  it("keeps a live status over a list asked for before it, and drops an older status event", () => {
    const since = userStore.mark();
    events[SocketEventType.USER_STATUS](status(3, "dnd", 200));
    // the list was read before they went on do not disturb
    userStore.add([known(3, { activeStatus: "online" })], since);
    assert.equal(userStore.presence.get(3)?.activeStatus, "dnd");
    assert.equal(userStore.get(3)?.username, "user3", "the record itself is still taken");
    // one asked for afterwards is newer
    userStore.add([known(3, { activeStatus: "online" })], userStore.mark());
    assert.equal(userStore.presence.get(3)?.activeStatus, "online");
    events[SocketEventType.USER_STATUS](status(3, "idle", 100));
    assert.equal(userStore.presence.get(3)?.activeStatus, "online");
  });

  it("never takes a status from a profile change, and learns of someone new from one", () => {
    userStore.add([known(4, { activeStatus: "online" })]);
    events[SocketEventType.USER_PROFILE_UPDATED]({
      userId: 4,
      user: known(4, { activeStatus: "offline", updatedAt: "2026-10-05T00:00:00.000Z" }),
    });
    assert.equal(userStore.presence.get(4)?.activeStatus, "online");
    events[SocketEventType.USER_PROFILE_UPDATED]({ userId: 5, user: known(5) });
    assert.equal(userStore.get(5)?.username, "user5");
    assert.equal(userStore.presence.get(5), undefined);
  });

  it("finds someone from another instance by the GUID their home instance gave them", () => {
    const guid = "user:other.example:d479de4c-ad01-413e-bf47-5d85cfdb0ceb";
    userStore.add([known(6, { username: "alice@other.example", instance: "other.example", guid })]);
    assert.equal(userStore.byGuid(guid), 6);
    assert.equal(userStore.get(6)?.instance, "other.example");
  });

  it("takes an unknown author from the message, without asking for them", () => {
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({ message: { channelId: 1, createdBy: 7, author: known(7) } });
    assert.equal(userStore.get(7)?.username, "user7");
    // a message has no status for its author
    assert.equal(userStore.presence.get(7)?.activeStatus, "offline");
  });

  it("knows everyone a channel's member list brings, with their status", async () => {
    api.channel.getChannelMembers = (async () => ({ members: [known(9, { activeStatus: "online" })] })) as any;
    await channelMemberStore.load(30);
    assert.equal(userStore.get(9)?.username, "user9");
    assert.equal(userStore.presence.get(9)?.activeStatus, "online");
  });
});

const getUserServers = api.server.getUserServers;
const getServer = api.server.getServer;
const listServerRoles = api.role.listServerRoles;
const role = (id: number, fields: Partial<IServerRole> = {}) => ({
  id,
  name: `role${id}`,
  color: null,
  position: id,
  ...fields,
});
const member = (serverId: number, userId: number, fields: Partial<IServerMember> = {}) =>
  ({
    serverId,
    userId,
    nickname: null,
    user: known(userId),
    roles: [],
    timeoutUntil: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...fields,
  }) as IServerMember;
const server = (id: number, members: IServerMember[] = [], fields: Partial<IServer> = {}) =>
  ({
    id,
    guid: `server:here.example:${id}`,
    createdBy: 1,
    name: `server${id}`,
    description: null,
    icon: null,
    banner: null,
    color: null,
    config: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    members,
    ...fields,
  }) as IServer;
const serverIds = () => serverStore.all().map((item) => item.id);

describe("server stores", () => {
  const serverEvents = serverStore.events({ userId: 1 });
  const memberEvents = serverMemberStore.events({ userId: 1 });
  const roleEvents = roleStore.events();
  afterEach(() => {
    api.server.getUserServers = getUserServers;
    api.server.getServer = getServer;
    api.role.listServerRoles = listServerRoles;
    serverStore.clear();
    serverMemberStore.clear();
    roleStore.clear();
    userStore.clear();
  });

  it("keeps members apart from the servers, with the people in the user store", async () => {
    api.server.getUserServers = (async () => ({
      servers: [server(5, [member(5, 1), member(5, 2, { nickname: "Bee" })])],
    })) as any;
    await serverStore.load();
    assert.deepEqual(serverIds(), [5]);
    assert.equal("members" in serverStore.all()[0], false);
    assert.deepEqual(
      serverMemberStore.get(5).map((row) => row.userId),
      [1, 2],
    );
    assert.equal("user" in serverMemberStore.get(5)[0], false);
    assert.equal(userStore.get(2)?.username, "user2");
    assert.equal(serverMemberStore.nickname(5, 2), "Bee");
  });

  it("renders a server's readers only for that server's changes, not its members'", async () => {
    api.server.getUserServers = (async () => ({ servers: [server(5, [member(5, 1)]), server(6)] })) as any;
    await serverStore.load();
    const list = serverStore.all();
    let serverChanges = 0;
    const stop = serverStore.subscribe(() => serverChanges++);

    memberEvents[SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED]({ serverId: 5, userId: 1, timeoutUntil: "2099-01-01" });
    // the same list read again
    await serverStore.load();
    assert.equal(serverStore.all(), list);
    assert.equal(serverChanges, 0);

    serverEvents[SocketEventType.SERVER_UPDATED]({ server: { id: 6, name: "renamed" } });
    assert.equal(serverChanges, 1);
    assert.equal(serverStore.get(6)?.name, "renamed");
    assert.equal(serverStore.get(5), list[0]);
    stop();
  });

  it("changes the nickname revision only when a nickname does", async () => {
    api.server.getUserServers = (async () => ({ servers: [server(5, [member(5, 1), member(5, 2)])] })) as any;
    await serverStore.load();
    const before = serverMemberStore.nicknameRevision();

    memberEvents[SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED]({ serverId: 5, userId: 2, timeoutUntil: "2099-01-01" });
    assert.equal(serverMemberStore.member(5, 2)?.timeoutUntil, "2099-01-01");
    assert.equal(serverMemberStore.nicknameRevision(), before);

    memberEvents[SocketEventType.SERVER_MEMBER_UPDATED]({ serverId: 5, userId: 2, nickname: "Bee" });
    assert.equal(serverMemberStore.nickname(5, 2), "Bee");
    assert.notEqual(serverMemberStore.nicknameRevision(), before);
  });

  it("keeps the user's own memberships the same object until their own roles or timeout change", async () => {
    api.server.getUserServers = (async () => ({
      servers: [server(5, [member(5, 1, { roles: [role(3) as IServerRole] }), member(5, 2)])],
    })) as any;
    await serverStore.load();
    const own = serverMemberStore.own();
    assert.deepEqual(
      own[5]?.roles.map((item) => item.id),
      [3],
    );

    memberEvents[SocketEventType.SERVER_MEMBER_UPDATED]({ serverId: 5, userId: 2, nickname: "Bee" });
    memberEvents[SocketEventType.SERVER_MEMBER_LEFT]({ serverId: 5, userId: 2 });
    assert.equal(serverMemberStore.own(), own);
    assert.deepEqual(
      serverMemberStore.get(5).map((row) => row.userId),
      [1],
    );

    memberEvents[SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED]({ serverId: 5, userId: 1, timeoutUntil: "2099-01-01" });
    assert.notEqual(serverMemberStore.own(), own);
    assert.equal(serverMemberStore.own()[5]?.timeoutUntil, "2099-01-01");
  });

  it("drops a server this user left or that was deleted, and says so", async () => {
    api.server.getUserServers = (async () => ({
      servers: [server(5, [member(5, 1)]), server(6, [member(6, 1)])],
    })) as any;
    await serverStore.load();
    const left: number[] = [];
    const stop = serverStore.onLeave((serverId) => left.push(serverId));

    // someone else leaving is a member change only
    serverEvents[SocketEventType.SERVER_MEMBER_LEFT]({ serverId: 5, userId: 2 });
    assert.deepEqual(serverIds(), [5, 6]);

    serverEvents[SocketEventType.SERVER_MEMBER_LEFT]({ serverId: 5, userId: 1 });
    serverEvents[SocketEventType.SERVER_DELETED]({ serverId: 6 });
    assert.deepEqual(serverIds(), []);
    assert.deepEqual(left, [5, 6]);
    assert.equal(serverMemberStore.get(5).length, 0);
    stop();
  });

  it("does not let a list read before leaving a server put it back", async () => {
    api.server.getUserServers = (async () => ({ servers: [server(5, [member(5, 1)])] })) as any;
    await serverStore.load();
    let answer: (value: unknown) => void = () => {};
    api.server.getUserServers = (() => new Promise((resolve) => (answer = resolve))) as any;
    const stale = serverStore.load();
    serverStore.forget(5);
    answer({ servers: [server(5, [member(5, 1)])] });
    assert.equal(await stale, null);
    assert.deepEqual(serverIds(), []);
  });

  it("re-reads one server's members when someone else joins it", async () => {
    api.server.getUserServers = (async () => ({ servers: [server(5, [member(5, 1)])] })) as any;
    await serverStore.load();
    let asked = 0;
    api.server.getServer = (async () => {
      asked++;
      return { server: server(5, [member(5, 1), member(5, 3)]) };
    }) as any;
    // this user joining is SERVER_JOINED's, which reads the whole list
    serverEvents[SocketEventType.SERVER_MEMBER_JOINED]({ serverId: 5, user: { id: 1 } });
    assert.equal(asked, 0);
    serverEvents[SocketEventType.SERVER_MEMBER_JOINED]({ serverId: 5, user: { id: 3 } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(asked, 1);
    assert.deepEqual(
      serverMemberStore.get(5).map((row) => row.userId),
      [1, 3],
    );
    assert.equal(userStore.get(3)?.username, "user3");
  });

  it("takes a server's roles from the roles event without reading them again", async () => {
    let asked = 0;
    api.role.listServerRoles = (async () => {
      asked++;
      return { roles: [role(1), role(2)] };
    }) as any;
    await roleStore.load(5);
    const roles = roleStore.get(5);
    assert.equal(roles.length, 2);

    roleEvents[SocketEventType.SERVER_ROLES_UPDATED]({ serverId: 5, roles: [role(1), role(2), role(3)] });
    assert.equal(roleStore.get(5).length, 3);
    // the same roles again keep the array readers hold
    const updated = roleStore.get(5);
    roleEvents[SocketEventType.SERVER_ROLES_UPDATED]({ serverId: 5, roles: [role(1), role(2), role(3)] });
    assert.equal(roleStore.get(5), updated);
    assert.equal(asked, 1);
  });

  it("keeps roles shown when reading them again fails", async () => {
    api.role.listServerRoles = (async () => ({ roles: [role(1)] })) as any;
    await roleStore.load(5);
    api.role.listServerRoles = (async () => {
      throw new Error("offline");
    }) as any;
    await roleStore.load(5);
    assert.equal(roleStore.get(5).length, 1);
    await roleStore.load(6);
    assert.equal(roleStore.get(6).length, 0);
  });
});

const getFriends = api.friends.getFriends;
const friendship = (id: number, userId: number, fields: Record<string, unknown> = {}) => ({
  id,
  initiatorId: 1,
  recipientId: userId,
  status: "ACCEPTED",
  user: known(userId),
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  ...fields,
});
const friendIds = (list: "friends" | "incoming" | "outgoing" | "blocked") =>
  friendStore.get(list).map((row) => row.userId);

describe("friend store", () => {
  const events = friendStore.events({ userId: 1 });
  afterEach(() => {
    api.friends.getFriends = getFriends;
    friendStore.clear();
    userStore.clear();
  });

  it("keeps the other person's id, with the person in the user store", async () => {
    api.friends.getFriends = (async () => ({ friendships: [friendship(9, 2), friendship(10, 3)] })) as any;
    await friendStore.loadFriends();
    assert.deepEqual(friendIds("friends"), [2, 3]);
    assert.equal("user" in friendStore.get("friends")[0], false);
    assert.equal(userStore.get(3)?.username, "user3");
    assert.equal(friendStore.findWith(3)?.id, 10);

    // the same list read again keeps the array readers hold
    const rows = friendStore.get("friends");
    await friendStore.loadFriends();
    assert.equal(friendStore.get("friends"), rows);
  });

  it("follows requests, acceptances and removals made elsewhere", () => {
    events[SocketEventType.FRIEND_REQUEST]({ friendshipId: 11, initiator: known(4) });
    events[SocketEventType.FRIEND_REQUEST]({ friendshipId: 11, initiator: known(4) });
    assert.deepEqual(friendIds("incoming"), [4]);
    assert.equal(friendStore.get("incoming")[0].recipientId, 1);
    assert.equal(userStore.get(4)?.username, "user4");

    events[SocketEventType.FRIEND_ACCEPT]({ friendshipId: 11, friend: known(4) });
    assert.deepEqual(friendIds("incoming"), []);
    assert.deepEqual(friendIds("friends"), [4]);

    events[SocketEventType.FRIEND_REMOVE]({ userId: 4 });
    assert.deepEqual(friendIds("friends"), []);
  });

  it("does not let a list read before a sign-out fill the next session", async () => {
    let answer: (value: unknown) => void = () => {};
    api.friends.getFriends = (() => new Promise((resolve) => (answer = resolve))) as any;
    const stale = friendStore.loadFriends();
    friendStore.clear();
    answer({ friendships: [friendship(9, 2)] });
    await stale;
    assert.deepEqual(friendIds("friends"), []);
  });

  it("keeps a removal that arrived while a read was out over that read's answer", async () => {
    api.friends.getFriends = (async () => ({ friendships: [friendship(9, 2), friendship(10, 3)] })) as any;
    await friendStore.loadFriends();
    let answer: (value: unknown) => void = () => {};
    api.friends.getFriends = (() => new Promise((resolve) => (answer = resolve))) as any;
    const reading = friendStore.loadFriends();
    // the answer was worked out before they unfriended
    events[SocketEventType.FRIEND_REMOVE]({ userId: 3 });
    answer({ friendships: [friendship(9, 2), friendship(10, 3)] });
    await reading;
    assert.deepEqual(friendIds("friends"), [2]);
  });
});

const getPrivateChannels = api.channel.getPrivateChannels;
const conversation = (id: number, memberIds: number[], fields: Partial<IChannel> = {}) =>
  ({
    id,
    type: "PRIVATE",
    name: null,
    members: memberIds.map((userId) => ({ userId, channelId: id, user: known(userId), role: "member" })),
    lastMessageAt: "2026-10-01T00:00:00.000Z",
    hiddenAt: null,
    ...fields,
  }) as unknown as IChannel;
const conversationIds = () => conversationStore.all().map((item) => item.id);

describe("conversation store", () => {
  const events = conversationStore.events({ userId: 1 });
  afterEach(() => {
    api.channel.getPrivateChannels = getPrivateChannels;
    conversationStore.clear();
    userStore.clear();
  });

  it("reads the list with its people, and takes new conversations and new members as they come", async () => {
    api.channel.getPrivateChannels = (async () => ({
      channels: [conversation(5, [1, 2], { hiddenAt: "2026-10-02T00:00:00.000Z" })],
    })) as any;
    await conversationStore.load();
    assert.deepEqual(conversationIds(), [5]);
    assert.equal(userStore.get(2)?.username, "user2");

    events[SocketEventType.CHANNEL_PRIVATE_CREATED]({ channel: conversation(6, [1, 3]) });
    // people added to a known one: the new member list, and what the list knew of it kept
    events[SocketEventType.CHANNEL_PRIVATE_CREATED]({ channel: conversation(5, [1, 2, 4], { hiddenAt: null }) });
    assert.deepEqual(conversationIds(), [5, 6]);
    assert.deepEqual(
      conversationStore.get(5)?.members?.map((member) => member.userId),
      [1, 2, 4],
    );
    assert.equal(conversationStore.get(5)?.hiddenAt, "2026-10-02T00:00:00.000Z");
    assert.equal(userStore.get(4)?.username, "user4");
  });

  it("takes someone out of a group, and says so when it is this user who left", async () => {
    api.channel.getPrivateChannels = (async () => ({ channels: [conversation(5, [1, 2, 3])] })) as any;
    await conversationStore.load();
    const left: number[] = [];
    const stop = conversationStore.onLeave((channelId) => left.push(channelId));

    events[SocketEventType.CHANNEL_MEMBER_LEFT]({ channelId: 5, userId: 3 });
    assert.deepEqual(
      conversationStore.get(5)?.members?.map((member) => member.userId),
      [1, 2],
    );
    assert.deepEqual(left, []);

    events[SocketEventType.CHANNEL_MEMBER_LEFT]({ channelId: 5, userId: 1 });
    assert.deepEqual(conversationIds(), []);
    assert.deepEqual(left, [5]);
    stop();
  });

  it("closes only the one-to-one conversation with someone blocked, and asks again once it is lifted", async () => {
    api.channel.getPrivateChannels = (async () => ({
      channels: [conversation(5, [1, 2]), conversation(6, [1, 2, 3])],
    })) as any;
    await conversationStore.load();
    events[SocketEventType.USER_BLOCK_CHANGED]({ userId: 2, blocked: true });
    assert.equal(conversationStore.get(5)?.messagingRefusal, "messaging_blocked");
    assert.equal(conversationStore.get(6)?.messagingRefusal ?? null, null);

    // the block took the place of their friendship: the server says they can't message yet
    api.channel.getPrivateChannels = (async () => ({
      channels: [{ ...conversation(5, [1, 2]), messagingRefusal: "messaging_not_allowed" }, conversation(6, [1, 2, 3])],
    })) as any;
    events[SocketEventType.USER_BLOCK_CHANGED]({ userId: 2, blocked: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(conversationStore.get(5)?.messagingRefusal, "messaging_not_allowed");

    // and once they are friends again, it opens
    api.channel.getPrivateChannels = (async () => ({
      channels: [conversation(5, [1, 2]), conversation(6, [1, 2, 3])],
    })) as any;
    events[SocketEventType.FRIEND_ACCEPT]({ friendshipId: 1, friend: { id: 2 } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(conversationStore.get(5)?.messagingRefusal, null);
  });

  it("brings a hidden conversation back on a new message, and never moves one back in time", async () => {
    api.channel.getPrivateChannels = (async () => ({
      channels: [conversation(5, [1, 2], { hiddenAt: "2026-10-02T00:00:00.000Z" })],
    })) as any;
    await conversationStore.load();
    const list = conversationStore.all();

    // a server message leaves the list as it was
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({ message: { channelId: 99, createdAt: Date.now() } });
    assert.equal(conversationStore.all(), list);

    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({
      message: { channelId: 5, createdAt: Date.parse("2026-10-05T00:00:00.000Z") },
    });
    assert.equal(conversationStore.get(5)?.hiddenAt, null);
    assert.equal(conversationStore.get(5)?.lastMessageAt, "2026-10-05T00:00:00.000Z");

    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({
      message: { channelId: 5, createdAt: Date.parse("2026-10-03T00:00:00.000Z") },
    });
    assert.equal(conversationStore.get(5)?.lastMessageAt, "2026-10-05T00:00:00.000Z");
  });

  it("redraws members' names and pictures, and leaves the list alone for anyone not in it", async () => {
    api.channel.getPrivateChannels = (async () => ({ channels: [conversation(5, [1, 2])] })) as any;
    await conversationStore.load();
    const list = conversationStore.all();
    events[SocketEventType.USER_PROFILE_UPDATED]({ userId: 9, user: known(9, { displayName: "Nobody here" }) });
    assert.equal(conversationStore.all(), list);

    events[SocketEventType.USER_PROFILE_UPDATED]({ userId: 2, user: known(2, { displayName: "Bee" }) });
    assert.equal(conversationStore.get(5)?.members?.find((member) => member.userId === 2)?.user.displayName, "Bee");
  });

  it("does not let a read from before a sign-out fill the next session", async () => {
    let answer: (value: unknown) => void = () => {};
    api.channel.getPrivateChannels = (() => new Promise((resolve) => (answer = resolve))) as any;
    const stale = conversationStore.load();
    assert.equal(conversationStore.isLoading(), true);
    conversationStore.clear();
    answer({ channels: [conversation(5, [1, 2])] });
    await stale;
    assert.deepEqual(conversationIds(), []);
    assert.equal(conversationStore.isLoading(), false);
  });
});

describe("selection store", () => {
  afterEach(() => selectionStore.clear());

  it("tells DataBootstrap of what someone opens before it opens, and not of its own moves", () => {
    const heard: { change: SelectChange; openBefore: number | null }[] = [];
    const stop = selectionStore.onSelect((change) => heard.push({ change, openBefore: selectionStore.channelId() }));
    selectionStore.selectServer(4);
    selectionStore.selectChannel(40, { refreshHistory: true });
    assert.deepEqual(selectionStore.get(), { serverId: 4, channelId: 40 });
    assert.deepEqual(heard, [
      { change: { serverId: 4 }, openBefore: null },
      { change: { channelId: 40, refreshHistory: true }, openBefore: null },
    ]);

    selectionStore.setChannel(41);
    assert.equal(selectionStore.channelId(), 41);
    assert.equal(heard.length, 2);
    stop();
  });

  it("keeps what is open the same object until it changes", () => {
    selectionStore.setServer(4);
    const open = selectionStore.get();
    let changes = 0;
    const stop = selectionStore.subscribe(() => changes++);
    selectionStore.setServer(4);
    assert.equal(selectionStore.get(), open);
    assert.equal(changes, 0);
    stop();
  });

  it("empties what is open for the next account", () => {
    selectionStore.setServer(4);
    selectionStore.setChannel(40);
    selectionStore.clear();
    assert.deepEqual(selectionStore.get(), { serverId: null, channelId: null });
  });
});

describe("app store", () => {
  afterEach(() => appStore.clear());

  it("starts loading, reports how the loads went, and a retry runs one again", () => {
    assert.equal(appStore.startup.get().loading, true);
    assert.equal(appStore.serverLoad.get().loading, false);
    appStore.startup.set({ loading: false, error: "offline" });
    const before = appStore.startup.get().version;
    appStore.startup.retry();
    assert.equal(appStore.startup.get().version, before + 1);
    assert.equal(appStore.startup.get().error, "offline");

    appStore.serverLoad.set({ loading: true });
    appStore.serverLoad.retry();
    assert.deepEqual(appStore.serverLoad.get(), { loading: true, error: null, version: 1 });

    appStore.clear();
    assert.deepEqual(appStore.startup.get(), { loading: true, error: null, version: 0 });
  });
});

describe("voice access store", () => {
  const events = voiceAccessStore.events({ userId: 1 });
  const getServerChannels = api.server.getServerChannels;
  const hiddenChannel = { id: 70, serverId: 7, name: "Back room", type: "SERVER_VOICE" } as unknown as IChannel;
  const move = (hidden: boolean) =>
    events[SocketEventType.VOICE_MOVE_REQUESTED]({
      temporary: true,
      hidden,
      channelId: 70,
      serverId: 7,
      channel: hiddenChannel,
    });
  afterEach(() => {
    api.server.getServerChannels = getServerChannels;
    voiceAccessStore.clear();
    channelStore.clear();
    selectionStore.clear();
  });

  it("lists a hidden channel while the access lasts, and closes it when the access ends while it is open", async () => {
    api.server.getServerChannels = (async () => ({ channels: [], categories: [] })) as any;
    await channelStore.load(7);
    const revoked: number[] = [];
    const stop = voiceAccessStore.onRevoke((channelId) => revoked.push(channelId));

    move(true);
    assert.equal(voiceAccessStore.has(70), true);
    assert.equal(channelStore.channel(70)?.name, "Back room");

    selectionStore.setChannel(70);
    events[SocketEventType.CHANNEL_PARTICIPANT_LEFT]({ channelId: 70, userId: 1 });
    assert.equal(voiceAccessStore.has(70), false);
    assert.equal(channelStore.channel(70), undefined);
    assert.equal(selectionStore.channelId(), null);
    assert.deepEqual(revoked, [70]);
    stop();
  });

  it("keeps a channel moved into listed when its server's layout is read again, until the access ends", async () => {
    api.server.getServerChannels = (async () => ({ channels: [], categories: [] })) as any;
    await channelStore.load(7);
    move(true);

    // a role change sends the layout, which leaves the hidden channel out
    channelStore.events()[SocketEventType.SERVER_CHANNELS_UPDATED]({ serverId: 7, channels: [], categories: [] });
    assert.equal(channelStore.channel(70)?.name, "Back room");

    events[SocketEventType.VOICE_ACCESS_REVOKED]({ channelId: 70 });
    channelStore.replace(7, [], []);
    assert.equal(channelStore.channel(70), undefined);
  });

  it("ends the access a minute after the move unless they joined the call", () => {
    const realSetTimeout = globalThis.setTimeout;
    const pending: (() => void)[] = [];
    globalThis.setTimeout = ((run: () => void, delay: number) => {
      assert.equal(delay, VOICE_ACCESS_GRACE_MS);
      pending.push(run);
      return pending.length;
    }) as any;
    try {
      move(false);
      pending.shift()?.();
      assert.equal(voiceAccessStore.has(70), false);

      move(false);
      // someone else joining keeps the clock running; this user joining stops it
      events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({ channelId: 70, user: { id: 2 } });
      events[SocketEventType.CHANNEL_PARTICIPANT_JOINED]({ channelId: 70, user: { id: 1 } });
      assert.equal(voiceAccessStore.has(70), true);
      // the call finishing ends it too
      events[SocketEventType.CHANNEL_ROOM_FINISHED]({ channelId: 70 });
      assert.equal(voiceAccessStore.has(70), false);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });
});

describe("unread store", () => {
  const events = unreadStore.events({ userId: 1 });
  const getChannelUnreadCounts = api.read.getChannelUnreadCounts;
  const markAllAsRead = api.read.markAllAsRead;
  const getPeerSettingsForUnread = api.peer.getPeerSettings;
  const message = (id: number, channelId: number, fields: Record<string, unknown> = {}) =>
    ({ id, channelId, createdBy: 2, createdAt: Date.parse("2026-10-10T00:00:00.000Z") + id, ...fields }) as any;
  const counts = (channelId: number) => ({
    unread: unreadStore.view().unreadByChannel[channelId] ?? 0,
    mentions: unreadStore.view().mentionsByChannel[channelId] ?? 0,
  });
  afterEach(() => {
    api.read.getChannelUnreadCounts = getChannelUnreadCounts;
    api.read.markAllAsRead = markAllAsRead;
    api.peer.getPeerSettings = getPeerSettingsForUnread;
    unreadStore.clear();
    peerStore.clear();
    selectionStore.clear();
  });
  const peersLoaded = async (peerSettings: unknown[] = []) => {
    api.peer.getPeerSettings = (async () => ({ peerSettings })) as any;
    peerStore.events({ userId: 1 });
    await peerStore.load();
  };

  it("counts a new message in a channel not opened yet, and its mention, but not from someone muted", async () => {
    await peersLoaded([{ peerId: 3, isMuted: true }]);
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({ message: message(1, 10) });
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({
      message: message(2, 10, { mentionUserIds: [1], mentionDirectUserIds: [1] }),
    });
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({ message: message(3, 10, { createdBy: 3 }) });
    // the open channel's badge is the read position's to keep
    selectionStore.setChannel(11);
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({ message: message(4, 11) });
    assert.deepEqual(counts(10), { unread: 2, mentions: 1 });
    assert.deepEqual(counts(11), { unread: 0, mentions: 0 });
  });

  it("counts after a read position, and takes a read position's counts as they come", async () => {
    await peersLoaded();
    unreadStore.applyReadState(10, { lastReadAt: "2026-10-10T00:00:00.005Z", unreadCount: 0, mentionCount: 0 });
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({ message: message(3, 10) });
    assert.deepEqual(counts(10), { unread: 0, mentions: 0 });
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({ message: message(9, 10) });
    assert.equal(unreadStore.readState(10)?.unreadCount, 1);

    events[SocketEventType.CHANNEL_READ_STATE_UPDATED]({
      channelId: 10,
      lastReadAt: "2026-10-10T00:00:01.000Z",
      unreadCount: 0,
      mentionCount: "0",
    });
    assert.deepEqual(counts(10), { unread: 0, mentions: 0 });
    assert.equal(unreadStore.readState(10)?.lastReadAt, "2026-10-10T00:00:01.000Z");
  });

  it("keeps a read position over counts read before it", async () => {
    let answer: (value: unknown) => void = () => {};
    api.read.getChannelUnreadCounts = (() => new Promise((resolve) => (answer = resolve))) as any;
    const reading = unreadStore.refresh();
    unreadStore.applyReadState(10, { lastReadAt: "2026-10-10T00:00:00.000Z", unreadCount: 0, mentionCount: 0 });
    answer({ unreadCounts: { 10: 5, 20: 3 }, mentionCounts: { 10: 1 }, serverUnreadCounts: { 7: 3 } });
    await reading;
    assert.deepEqual(counts(10), { unread: 0, mentions: 0 });
    assert.deepEqual(counts(20), { unread: 3, mentions: 0 });
  });

  it("reads the counts again when a message arrives while a channel is being marked read", async () => {
    await peersLoaded();
    let answer: (value: unknown) => void = () => {};
    api.read.markAllAsRead = (() => new Promise((resolve) => (answer = resolve))) as any;
    let reads = 0;
    api.read.getChannelUnreadCounts = (async () => {
      reads++;
      return { unreadCounts: { 10: 1 }, mentionCounts: {} };
    }) as any;
    const marking = unreadStore.markChannelRead(10);
    events[SocketEventType.CHANNEL_MESSAGE_ADDED]({ message: message(1, 10) });
    answer({ channelRead: { lastReadAt: "2026-10-10T00:00:00.000Z", unreadCount: 0, mentionCount: 0 } });
    await marking;
    assert.equal(reads, 1);
    assert.deepEqual(counts(10), { unread: 1, mentions: 0 });
  });

  it("keeps a newer read position over an older answer, and drops an answer after a sign-out", async () => {
    unreadStore.applyReadState(10, { lastReadAt: "2026-10-10T00:00:02.000Z", unreadCount: 0, mentionCount: 0 });
    // read further on another device first; this device's older answer lands after
    unreadStore.applyReadState(10, { lastReadAt: "2026-10-10T00:00:01.000Z", unreadCount: 5, mentionCount: 1 });
    assert.equal(unreadStore.readState(10)?.lastReadAt, "2026-10-10T00:00:02.000Z");
    assert.deepEqual(counts(10), { unread: 0, mentions: 0 });

    let answer: (value: unknown) => void = () => {};
    api.read.markAllAsRead = (() => new Promise((resolve) => (answer = resolve))) as any;
    const marking = unreadStore.markChannelRead(20);
    unreadStore.clear();
    answer({ channelRead: { lastReadAt: "2026-10-10T00:00:03.000Z", unreadCount: 0, mentionCount: 0 } });
    await marking;
    assert.equal(unreadStore.readState(20), undefined);
  });

  it("keeps the same read states and counts when a refresh changes nothing", async () => {
    api.read.getChannelUnreadCounts = (async () => ({ unreadCounts: { 10: 2 }, mentionCounts: {} })) as any;
    unreadStore.applyReadState(10, { lastReadAt: "2026-10-10T00:00:00.000Z", unreadCount: 2, mentionCount: 0 });
    await unreadStore.refresh();
    const readStates = unreadStore.readStates();
    const view = unreadStore.view();
    await unreadStore.refresh();
    assert.equal(unreadStore.readStates(), readStates);
    assert.equal(unreadStore.view(), view);
  });

  it("shows badges as people see them: muted conversations, suppressed mentions and muted channels", () => {
    const state = {
      readStates: {},
      unreadByChannel: { 10: 2, 11: 4, 30: 1 },
      mentionsByChannel: { 10: 1, 11: 1, 30: 1 },
      unreadByServerFromApi: { 7: 9, 8: 5 },
      mentionsByServerFromApi: { 8: 2 },
      sources: {},
      activity: {},
    };
    const dm = conversation(30, [1, 3]);
    const inputs = {
      badgesEnabled: true,
      selfId: 1,
      peerSettings: { 3: { peerId: 3, isMuted: true } } as any,
      conversations: [dm],
      openChannels: [
        { id: 10, serverId: 7 },
        { id: 11, serverId: 7 },
      ] as unknown as IChannel[],
      settings: {
        servers: {},
        channels: { 11: { channelId: 11, serverId: 7, muted: true, level: "nothing" } } as any,
      },
    };
    const view = deriveUnreadView(state, inputs);
    assert.equal(view.unreadByChannel[30], 0);
    assert.equal(view.mentionsByChannel[11], 0);
    // the open server is totalled here, leaving its muted channel out; others are the API's
    assert.equal(view.unreadByServer[7], 2);
    assert.equal(view.unreadByServer[8], 5);
    assert.equal(view.totalUnreadCount, 7);
    assert.deepEqual(deriveUnreadView(state, { ...inputs, badgesEnabled: false }).unreadByChannel, {});
  });
});

describe("data stores", () => {
  it("keeps an unchanged value and tells no one, and tells once for a batch", () => {
    const store = createKeyedStore<number, readonly number[]>(
      (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
    );
    let changes = 0;
    const unsubscribe = store.subscribe(() => changes++);
    const first = [1, 2];
    store.set(1, first);
    store.set(1, [1, 2]);
    assert.equal(store.get(1), first);
    assert.equal(changes, 1);

    store.batch(() => {
      store.set(2, [3]);
      store.set(3, [4]);
      store.delete(1);
    });
    assert.equal(changes, 2);
    assert.deepEqual(store.keys(), [2, 3]);

    const before = store.generation;
    store.clear();
    assert.equal(store.generation, before + 1);
    assert.equal(changes, 3);
    unsubscribe();
  });

  it("every registered store clears, and shrugs off events with nothing useful in them", () => {
    for (const store of dataStores) {
      const events = store.events({ userId: 1 });
      for (const handle of Object.values(events)) {
        assert.doesNotThrow(() => handle?.(undefined));
        assert.doesNotThrow(() => handle?.({}));
      }
      assert.doesNotThrow(() => store.clear());
    }
  });
});

describe("instance user search", () => {
  const users = [
    { id: 1, username: "admin", displayName: "Cel", instanceRole: "ADMIN" as const, createdAt: "2026-01-04" },
    { id: 2, username: "mod_mia", displayName: null, instanceRole: "MOD" as const, createdAt: "2026-01-03" },
    { id: 3, username: "bob", displayName: "Bobby Tables", instanceRole: "USER" as const, createdAt: "2026-01-02" },
    { id: 4, username: "newcomer", instanceRole: null, createdAt: "2026-01-01" },
  ];
  const ids = (list: { id: number }[]) => list.map((user) => user.id);

  it("matches the username or display name anywhere, ignoring case and spaces around it", () => {
    assert.deepEqual(ids(queryInstanceUsers(users, DEFAULT_USER_QUERY)), [1, 2, 3, 4]);
    assert.deepEqual(ids(queryInstanceUsers(users, { ...DEFAULT_USER_QUERY, search: "  TABLES " })), [3]);
    assert.deepEqual(ids(queryInstanceUsers(users, { ...DEFAULT_USER_QUERY, search: "cel" })), [1]);
    assert.deepEqual(ids(queryInstanceUsers(users, { ...DEFAULT_USER_QUERY, search: "zzz" })), []);
  });

  it("filters by role, counting a user without one as an ordinary user", () => {
    assert.deepEqual(ids(queryInstanceUsers(users, { ...DEFAULT_USER_QUERY, role: "ADMIN" })), [1]);
    assert.deepEqual(ids(queryInstanceUsers(users, { ...DEFAULT_USER_QUERY, role: "USER" })), [3, 4]);
    assert.deepEqual(ids(queryInstanceUsers(users, { ...DEFAULT_USER_QUERY, search: "mia", role: "USER" })), []);
  });
});

describe("conversations beside each other", () => {
  it("carries a dragged conversation, and refuses anything else", () => {
    for (const drag of [
      { kind: "channel", channelId: 12 },
      { kind: "user", userId: 7, userGuid: "user:local.example:7" },
    ] as const) {
      assert.deepEqual(decodeConversationDrag(encodeConversationDrag(drag)), drag);
    }
    for (const text of [null, "", "12", "not json", '{"kind":"channel","channelId":-1}', '{"kind":"server","id":1}']) {
      assert.equal(decodeConversationDrag(text), null);
    }
  });
});

describe("servers pinned to the top bar", () => {
  it("a dragged pin lands before or after the one it is dropped on", () => {
    assert.deepEqual(moveBeside([1, 2, 3, 4], 1, 3, false), [2, 1, 3, 4]);
    assert.deepEqual(moveBeside([1, 2, 3, 4], 1, 3, true), [2, 3, 1, 4]);
    assert.deepEqual(moveBeside([1, 2, 3, 4], 4, 1, false), [4, 1, 2, 3]);
    assert.deepEqual(moveBeside([1, 2, 3, 4], 2, 4, true), [1, 3, 4, 2]);
    // onto itself, or from or onto something no longer pinned, changes nothing
    const ids = [1, 2, 3];
    assert.equal(moveBeside(ids, 2, 2, true), ids);
    assert.equal(moveBeside(ids, 9, 2, true), ids);
    assert.equal(moveBeside(ids, 2, 9, false), ids);
  });

  it("moves one place at a time and stops at either end", () => {
    assert.deepEqual(moveBy([1, 2, 3], 2, -1), [2, 1, 3]);
    assert.deepEqual(moveBy([1, 2, 3], 2, 1), [1, 3, 2]);
    const ids = [1, 2, 3];
    assert.equal(moveBy(ids, 1, -1), ids);
    assert.equal(moveBy(ids, 3, 1), ids);
    assert.equal(moveBy(ids, 9, 1), ids);
  });
});

describe("back and forward through the shell", () => {
  const page = (name: ShellLocation["page"]): ShellLocation => ({ page: name, serverId: null, channelId: null });
  const chat = (serverId: number | null, channelId: number | null): ShellLocation => ({
    page: "conversation",
    serverId,
    channelId,
  });
  const visit = (...locations: ShellLocation[]) =>
    locations.reduce(visitShellLocation, { entries: [], index: -1 } as ShellHistory);

  it("records each new place once, and lets a server's default channel stand in for the server", () => {
    const history = visit(page("home"), chat(1, null), chat(1, 10), chat(1, 10), chat(1, 11), chat(null, 20));
    assert.deepEqual(history.entries, [page("home"), chat(1, 10), chat(1, 11), chat(null, 20)]);
    assert.equal(history.index, 3);
  });

  it("drops what was ahead once somewhere new is visited, and keeps only the latest places", () => {
    const back = { ...visit(page("home"), page("friends"), page("inbox")), index: 0 };
    assert.deepEqual(visitShellLocation(back, chat(null, 30)).entries, [page("home"), chat(null, 30)]);

    const long = visit(...Array.from({ length: SHELL_HISTORY_LIMIT + 5 }, (_, i) => chat(null, i + 1)));
    assert.equal(long.entries.length, SHELL_HISTORY_LIMIT);
    assert.deepEqual(long.entries[0], chat(null, 6));
  });

  it("steps over places that can no longer be opened, and stops at either end", () => {
    const history = { ...visit(chat(1, 10), chat(2, 20), page("friends"), chat(3, 30)), index: 2 };
    const open = (location: ShellLocation) => location.serverId !== 2;
    assert.equal(stepShellHistory(history, -1, open), 0);
    assert.equal(stepShellHistory(history, 1, open), 3);
    assert.equal(stepShellHistory({ ...history, index: 0 }, -1, open), null);
    assert.equal(stepShellHistory({ ...history, index: 3 }, 1, open), null);
  });
});

describe("modern friends and conversation lists", () => {
  const person = (id: number, username: string, activeStatus = "offline") =>
    ({ id, username, activeStatus }) as IUserFull;
  const self = person(1, "Me");
  const alice = person(2, "Alice", "online");
  const bob = person(3, "Bob");
  const stranger = person(4, "Charlie");
  const unmessaged = person(5, "Zoe", "idle");
  const channel = (id: number, users: IUserFull[], extras: Partial<IChannel> = {}) =>
    ({ id, name: null, members: [self, ...users].map((user) => ({ userId: user.id, user })), ...extras }) as IChannel;
  const conversations = [
    channel(10, [alice]),
    channel(11, [stranger]),
    channel(12, [alice, bob], { name: "The group" }),
  ];
  const friends = [alice, bob, unmessaged];

  it("keeps DMs, nonfriends, groups and unmessaged friends in one most-recent-first list", () => {
    const result = buildConversations(conversations, friends, self.id, { 10: 100, 11: 300, 12: 200 });
    assert.deepEqual(
      result.map((entry) => entry.key),
      ["channel-11", "channel-12", "channel-10", "friend-3", "friend-5"],
    );
    assert.equal(result.filter((entry) => entry.user?.id === alice.id).length, 1);
    assert.equal(result.find((entry) => entry.key === "channel-12")!.user, undefined);
    assert.equal(result.find((entry) => entry.key === "channel-12")!.name, "The group");
    assert.deepEqual(
      conversations.map((entry) => entry.id),
      [10, 11, 12],
    );
  });

  it("routes only nonfriend conversations to inbox, including mixed groups and excluding blocked messages", () => {
    const result = buildConversations(
      [
        ...conversations,
        channel(13, [alice, stranger]),
        channel(14, [stranger], { messagingRefusal: "messaging_blocked" }),
      ],
      friends,
      self.id,
      {},
    );
    assert.deepEqual(
      result
        .filter((entry) => entry.isInbox)
        .map((entry) => entry.channel!.id)
        .sort(),
      [11, 13],
    );
    // The inbox classification is independent of whether messaging is blocked.
    assert.deepEqual(
      result
        .filter((entry) => entry.withStranger)
        .map((entry) => entry.channel!.id)
        .sort(),
      [11, 13, 14],
    );
  });

  it("supports name and online sorting while keeping recent chats first within online status", () => {
    const result = buildConversations(conversations, friends, self.id, { 10: 100, 11: 300, 12: 200 }, "online");
    assert.deepEqual(
      result.map((entry) => entry.key),
      ["channel-12", "channel-10", "friend-5", "channel-11", "friend-3"],
    );
    assert.deepEqual(
      buildConversations(conversations, friends, self.id, {}, "name").map((entry) => entry.name),
      ["Alice", "Bob", "Charlie", "The group", "Zoe"],
    );
  });

  it("keeps hidden friends and groups out of conversations without hiding their other chats", () => {
    const hiddenAt = new Date().toISOString();
    const result = buildConversations(
      [channel(10, [alice], { hiddenAt }), channel(11, [stranger], { hiddenAt }), conversations[2]],
      friends,
      self.id,
      {},
    );
    assert.ok(!result.some((entry) => entry.user?.id === alice.id));
    assert.ok(result.some((entry) => entry.key === "channel-12"));
    assert.ok(result.some((entry) => entry.key === "friend-5"));
    const hiddenGroup = buildConversations([channel(12, [alice, bob], { hiddenAt })], friends, self.id, {});
    assert.deepEqual(
      hiddenGroup.map((entry) => entry.key),
      ["friend-2", "friend-3", "friend-5"],
    );
  });

  it("lists every friend once on the friends home, around first, with their own direct chat", () => {
    const result = buildFriendEntries(friends, conversations, self.id, { 10: 100, 12: 200 });
    // Alice is online and Zoe idle, both around; Alice talked most recently; Bob is away
    assert.deepEqual(
      result.map((entry) => entry.key),
      ["friend-2", "friend-5", "friend-3"],
    );
    assert.equal(result[0].channel?.id, 10);
    assert.equal(result[0].lastActivity, 100);
    // the group with Bob in it is not his chat, and the stranger is no friend
    assert.equal(result.find((entry) => entry.key === "friend-3")!.channel, undefined);
    assert.ok(!result.some((entry) => entry.user?.id === stranger.id));
    assert.ok(result.every((entry) => entry.isFriend && !entry.isInbox));
  });

  it("keeps a friend whose chat is hidden, without the chat, so opening them brings it back", () => {
    const hiddenAt = new Date().toISOString();
    const result = buildFriendEntries([alice], [channel(10, [alice], { hiddenAt })], self.id, { 10: 100 });
    assert.equal(result.length, 1);
    assert.equal(result[0].channel, undefined);
    assert.equal(result[0].lastActivity, 100);
    // a chat in view wins over a hidden one with the same person
    const both = buildFriendEntries([alice], [channel(10, [alice], { hiddenAt }), channel(13, [alice])], self.id, {});
    assert.equal(both[0].channel?.id, 13);
  });

  it("counts people as around by their live status, over the list's own copy", () => {
    const live = { [alice.id]: "offline", [bob.id]: "online" } as Record<number, IUserFull["activeStatus"]>;
    const statusOf = (userId: number) => (live[userId] ? { activeStatus: live[userId] } : undefined);
    const result = buildFriendEntries(friends, conversations, self.id, {}, statusOf);
    assert.equal(result.find((entry) => entry.key === "friend-2")!.online, false);
    assert.equal(result.find((entry) => entry.key === "friend-3")!.online, true);
    // nobody said anything live about Zoe, so her own copy counts
    assert.equal(result.find((entry) => entry.key === "friend-5")!.online, true);
    const online = buildConversations(conversations, friends, self.id, {}, "online", statusOf);
    assert.equal(online.find((entry) => entry.key === "channel-10")!.online, false);
  });

  it("orders friends alike in presence and activity by name", () => {
    const busy = person(6, "anna", "dnd");
    const result = buildFriendEntries([alice, busy, bob], [], self.id, {});
    assert.deepEqual(
      result.map((entry) => entry.name),
      ["Alice", "anna", "Bob"],
    );
    assert.equal(result[1].online, true);
  });

  it("tolerates unavailable member details and avoids duplicating a known friend", () => {
    const missing = channel(15, []);
    missing.members!.push({ userId: 2 } as IChannel["members"] extends Array<infer T> | undefined ? T : never);
    const result = buildConversations([missing, { id: 16 } as IChannel], [alice], self.id, {});
    assert.equal(result.length, 2);
    assert.equal(result.find((entry) => entry.key === "channel-15")!.name, "Alice");
    assert.equal(result.find((entry) => entry.key === "channel-16")!.online, false);
  });
});

describe("settings held about people", () => {
  const updatePeerSetting = api.peer.updatePeerSetting;
  const getPeerSettings = api.peer.getPeerSettings;
  afterEach(() => {
    api.peer.updatePeerSetting = updatePeerSetting;
    api.peer.getPeerSettings = getPeerSettings;
    peerStore.clear();
  });

  it("shows a mute at once, recounts around it, and rolls it back without losing a soundboard mute", async () => {
    peerStore.events({ userId: 1 });
    const calls: string[] = [];
    const stop = peerStore.onMuteChange({
      before: () => void calls.push("before"),
      after: () => void calls.push("after"),
    });
    let fail!: (error: unknown) => void;
    api.peer.updatePeerSetting = ((_peerId: number, changes: { soundboardMuted?: boolean }) =>
      changes.soundboardMuted !== undefined
        ? Promise.resolve({ peerSetting: { peerId: 2, isMuted: true, soundboardMuted: true } })
        : new Promise((_resolve, reject) => (fail = reject))) as any;

    const muting = peerStore.setMuted(2, true);
    assert.equal(peerStore.isMuted(2), true);
    // a soundboard mute written while the first change is still out
    await peerStore.setSoundboardMuted(2, true);
    fail(new Error("offline"));
    await muting;

    assert.equal(peerStore.isMuted(2), false);
    assert.equal(peerStore.all()[2]?.soundboardMuted, true);
    assert.deepEqual(calls, ["before", "after"]);
    stop();
  });

  it("does not let a slow first read undo a newer update from another device", async () => {
    const events = peerStore.events({ userId: 1 });
    let answer!: (value: unknown) => void;
    api.peer.getPeerSettings = (() => new Promise((resolve) => (answer = resolve))) as any;
    const loading = peerStore.load();
    assert.equal(peerStore.isLoaded(), false);
    events[SocketEventType.PEER_SETTING_UPDATED]({ peerSetting: { peerId: 3, isMuted: true } as any });
    answer({
      peerSettings: [
        { peerId: 3, isMuted: false, note: "older" },
        { peerId: 4, isMuted: true },
      ],
    });
    await loading;

    assert.equal(peerStore.isMuted(3), true);
    assert.equal(peerStore.isMuted(4), true);
    assert.equal(peerStore.isLoaded(), true);
  });
});
