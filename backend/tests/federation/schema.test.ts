import { describe, it } from "mocha";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { FederationActivityType, MAX_GROUP_CONVERSATION_MEMBERS } from "@refract-chat/sdk";

import { SchemaError, checkActivity, checkResponse, requestBodies } from "../../src/federation/schema";

const LOCAL = "local.example";
const REMOTE = "remote.example";
const OTHER = "other.example";
const NOW = new Date().toISOString();

const guid = (type: string, domain = REMOTE) => `${type}:${domain}:${randomUUID()}`;
const user = (userGuid: string, username = "bob") => ({
  guid: userGuid,
  username,
  displayName: null,
  avatarShape: null,
  turbo: false,
  avatar: null,
  statusMessage: null,
  updatedAt: NOW,
});

function activity(type: FederationActivityType, payload: unknown, actor: string | null = null, extra = {}) {
  return { id: `activity:${REMOTE}:${randomUUID()}`, type, origin: REMOTE, actor, createdAt: NOW, payload, ...extra };
}

const check = (value: unknown) => checkActivity(REMOTE, LOCAL, value);
const refuses = (value: unknown, pattern?: RegExp) =>
  assert.throws(
    () => check(value),
    (error: unknown) => error instanceof SchemaError && (!pattern || pattern.test(error.message)),
  );

function serverSnapshot(changes: { server?: object; channel?: object; role?: object } = {}) {
  const serverGuid = guid("server");
  const role = {
    guid: guid("role"),
    name: "member",
    color: null,
    position: 0,
    systemKey: "member",
    serverPermissionMask: "ff",
    defaultChannelPermissionMask: "0",
    ...changes.role,
  };
  const owner = user(guid("user"), "owner");
  return {
    version: Date.now(),
    server: {
      guid: serverGuid,
      name: "There",
      description: null,
      color: null,
      ownerGuid: owner.guid,
      defaultRoleGuid: role.guid,
      icon: null,
      banner: null,
      ...changes.server,
    },
    roles: [role],
    categories: [],
    channels: [
      {
        guid: guid("channel"),
        serverGuid,
        categoryGuid: null,
        type: "SERVER_TEXT",
        name: "general",
        description: null,
        position: 0,
        isPrivate: false,
        slowModeSeconds: 0,
        userLimit: 0,
        syncedWithCategory: false,
        createdByGuid: owner.guid,
        overrides: [],
        createdAt: new Date().toISOString(),
        ...changes.channel,
      },
    ],
    members: [{ userGuid: owner.guid, nickname: null, timeoutUntil: null, roleGuids: [role.guid] }],
    users: [owner],
  };
}

function message(changes: object = {}) {
  return {
    guid: guid("message"),
    channelGuid: guid("channel"),
    authorGuid: guid("user"),
    content: "hi",
    replyToGuid: null,
    isEdited: false,
    isUrgent: false,
    mentionEveryone: false,
    mentionUserGuids: [],
    mentionDirectUserGuids: [],
    mentionRoleUserGuids: [],
    hiddenReason: null,
    attachments: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...changes,
  };
}

describe("federation: what other instances may send", () => {
  it("accepts only bounded host-owned soundboards, without duplicate or cross-instance IDs", () => {
    const board = {
      serverGuid: guid("server"),
      version: Date.now(),
      sounds: [
        {
          id: 731,
          guid: guid("sound"),
          name: "Entrance",
          emoji: "🎵",
          volume: 60,
          durationMs: 250,
          media: { guid: guid("media"), mediaType: "soundboard_sound", extension: "wav", fileName: null, size: 100 },
          createdAt: NOW,
        },
      ],
    };
    assert.equal(checkResponse("serverSoundboard", REMOTE, LOCAL, board).sounds[0].id, 731);
    const category = { id: 3, guid: guid("soundcategory"), name: "Greetings" };
    const categorized = { ...board, categories: [category], sounds: [{ ...board.sounds[0], categoryId: 3 }] };
    assert.equal(checkResponse("serverSoundboard", REMOTE, LOCAL, categorized).sounds[0].categoryId, 3);
    assert.equal(
      checkResponse("serverSoundboard", REMOTE, LOCAL, {
        ...categorized,
        categories: [{ ...category, name: "🎵".repeat(20) }],
      }).categories![0].name,
      "🎵".repeat(20),
    );
    for (const categories of [
      [],
      [{ ...category, guid: guid("soundcategory", OTHER) }],
      [{ ...category, name: "x".repeat(33) }],
      [{ ...category, name: " " }],
      [category, category],
      [category, { ...category, id: 4, guid: guid("soundcategory"), name: "greetings" }],
    ])
      refuses(activity("server.soundboard.updated", { ...categorized, categories }));
    for (const categoryId of [0, -1, "3", 4])
      refuses(activity("server.soundboard.updated", { ...categorized, sounds: [{ ...board.sounds[0], categoryId }] }));
    assert.equal(check(activity("server.soundboard.updated", board)).type, "server.soundboard.updated");
    refuses(activity("server.soundboard.updated", { ...board, serverGuid: guid("server", OTHER) }), /serverGuid/);
    refuses(activity("server.soundboard.updated", { ...board, sounds: [board.sounds[0], board.sounds[0]] }), /unique/);
    for (const changes of [
      { id: 0 },
      { guid: guid("sound", OTHER) },
      { volume: 101 },
      { durationMs: -1 },
      { emoji: "custom:7" },
      { media: { ...board.sounds[0].media, guid: guid("media", OTHER) } },
      { media: { ...board.sounds[0].media, extension: "html" } },
    ])
      refuses(activity("server.soundboard.updated", { ...board, sounds: [{ ...board.sounds[0], ...changes }] }));
  });

  it("validates federated entrance selections and client kinds", () => {
    const context = { origin: REMOTE, local: LOCAL, actor: guid("user") };
    const body = { channelGuid: guid("channel", LOCAL), entranceSoundId: 7, client: "mobile" };
    assert.equal(requestBodies.voiceToken(body, context, "").entranceSoundId, 7);
    for (const entranceSoundId of [null, 0, -1, 1.5, "7", Number.MAX_SAFE_INTEGER + 1])
      assert.throws(() => requestBodies.voiceToken({ ...body, entranceSoundId }, context, ""), /entranceSoundId/);
    assert.throws(() => requestBodies.voiceToken({ ...body, client: "unknown" }, context, ""), /client/);
  });

  it("accepts optional mobile platforms while rejecting unknown device metadata", () => {
    const userGuid = guid("user");
    const presence = { userGuid, activeStatus: "online", statusMessage: null, statusEmoji: null, masks: [] };
    for (const mobilePlatform of ["ios", "android", null, undefined]) {
      const checked = check(activity("user.presence.updated", { ...presence, mobilePlatform }, userGuid));
      assert.equal((checked.payload as any).mobilePlatform, mobilePlatform);
    }
    refuses(activity("user.presence.updated", { ...presence, mobilePlatform: "windows" }, userGuid), /mobilePlatform/);
  });

  it("accepts the optional Turbo badge only as a boolean", () => {
    const bob = user(guid("user"));
    const enabled = check(activity("user.updated", { user: { ...bob, turbo: true } }, bob.guid));
    assert.equal((enabled.payload as any).user.turbo, true);
    const older = { ...bob, turbo: undefined };
    assert.equal((check(activity("user.updated", { user: older }, bob.guid)).payload as any).user.turbo, undefined);
    refuses(activity("user.updated", { user: { ...bob, turbo: "true" } }, bob.guid), /turbo/);
  });

  it("takes whether an account is a bot as a yes or no, and nothing from an instance that doesn't say", () => {
    const bob = user(guid("user"));
    const said = (isBot: unknown) => check(activity("user.updated", { user: { ...bob, isBot } }, bob.guid)).payload;
    assert.equal((said(true) as any).user.isBot, true);
    assert.equal((said(false) as any).user.isBot, false);
    assert.equal((said(undefined) as any).user.isBot, undefined);
    refuses(activity("user.updated", { user: { ...bob, isBot: "true" } }, bob.guid), /isBot/);
  });

  it("accepts a banner only when it is held by the user's own instance", () => {
    const bob = user(guid("user"));
    const banner = { guid: guid("media"), mediaType: "user_banner", extension: "png", fileName: null, size: 10 };
    const checked = check(activity("user.updated", { user: { ...bob, banner } }, bob.guid));
    assert.equal((checked.payload as any).user.banner.guid, banner.guid);
    const elsewhere = { ...banner, guid: guid("media", "other.example") };
    refuses(activity("user.updated", { user: { ...bob, banner: elsewhere } }, bob.guid), /banner/);
  });

  it("passes a well-formed activity, dropping fields it doesn't know", () => {
    const bob = user(guid("user"));
    const checked = check(
      activity("user.updated", { user: { ...bob, instanceRole: "ADMIN" }, extra: 1 }, bob.guid, { smuggled: true }),
    );
    assert.deepEqual(checked.payload, {
      user: { ...bob, isBot: undefined, banner: undefined, profile: undefined },
    });
    assert.equal("smuggled" in checked, false);
  });

  it("refuses an envelope that names another instance", () => {
    const bob = guid("user");
    const payload = { user: user(bob) };
    refuses({ ...activity("user.updated", payload, bob), id: `activity:${OTHER}:${randomUUID()}` }, /id/);
    refuses({ ...activity("user.updated", payload, bob), origin: OTHER }, /origin/);
    refuses(activity("user.updated", payload, guid("user", OTHER)), /actor/);
    refuses(activity("user.updated", payload, guid("server")), /actor/);
    refuses({ ...activity("user.updated", payload, bob), type: "user.deleted" }, /type/);
  });

  it("refuses GUIDs that are malformed, of the wrong type, or not version 4 UUIDs", () => {
    refuses(activity("server.removed", { serverGuid: guid("channel"), userGuids: null }), /serverGuid/);
    refuses(activity("server.removed", { serverGuid: "server:remote.example:not-a-uuid", userGuids: null }));
    const notV4 = `server:${REMOTE}:d479de4c-ad01-113e-bf47-5d85cfdb0ceb`;
    refuses(activity("server.removed", { serverGuid: notV4, userGuids: null }));
    refuses(activity("server.removed", { serverGuid: guid("server"), userGuids: ["bob"] }), /userGuids\.0/);
  });

  it("only lets an owner name its own server and everything in it", () => {
    assert.ok(check(activity("server.snapshot", { snapshot: serverSnapshot() })));
    refuses(activity("server.snapshot", { snapshot: serverSnapshot({ server: { guid: guid("server", OTHER) } }) }));
    refuses(activity("server.snapshot", { snapshot: serverSnapshot({ role: { guid: guid("role", OTHER) } }) }));
    refuses(
      activity("server.snapshot", { snapshot: serverSnapshot({ channel: { serverGuid: guid("server") } }) }),
      /must be this server/,
    );
    refuses(activity("server.snapshot", { snapshot: serverSnapshot({ channel: { type: "PRIVATE" } }) }), /type/);
  });

  it("keeps supported AFK timers in server snapshots and accepts older snapshots without one", () => {
    for (const afkTimeoutSeconds of [undefined, 0, 60, 300, 600, 900, 1800, 3600]) {
      const snapshot = serverSnapshot({ server: { afkTimeoutSeconds } });
      const checked = checkResponse("server", REMOTE, LOCAL, { snapshot, messages: [] });
      assert.equal(checked.snapshot.server.afkTimeoutSeconds, afkTimeoutSeconds);
    }
    for (const afkTimeoutSeconds of [-1, 1, 61, 3601, "300", null]) {
      refuses(
        activity("server.snapshot", { snapshot: serverSnapshot({ server: { afkTimeoutSeconds } }) }),
        /afkTimeoutSeconds/,
      );
    }
  });

  it("keeps 18+ channel flags and accepts older snapshots without them", () => {
    for (const isNsfw of [undefined, false, true]) {
      const snapshot = serverSnapshot({ channel: { isNsfw } });
      const checked = checkResponse("server", REMOTE, LOCAL, { snapshot, messages: [] });
      assert.equal(checked.snapshot.channels[0].isNsfw, isNsfw);
    }
    for (const isNsfw of ["true", 1, null]) {
      refuses(activity("server.snapshot", { snapshot: serverSnapshot({ channel: { isNsfw } }) }), /isNsfw/);
    }
  });

  it("keeps AFK flags in live call updates and refuses invalid flags", () => {
    const channelGuid = guid("channel");
    const live = {
      version: Date.now(),
      users: [{ userGuid: guid("user"), username: "bob", isMuted: false, isDeaf: false, streams: [] }],
    };
    for (const isAfk of [undefined, false, true]) {
      const update = { ...live, users: [{ ...live.users[0], isAfk }] };
      assert.deepEqual(check(activity("channel.live.updated", { channelGuid, live: update })).payload, {
        channelGuid,
        live: update,
      });
    }
    refuses(
      activity("channel.live.updated", {
        channelGuid,
        live: { ...live, users: [{ ...live.users[0], isAfk: "true" }] },
      }),
      /isAfk/,
    );
  });

  it("never lets a snapshot make one of our users a server's owner or a channel's creator", () => {
    refuses(
      activity("server.snapshot", { snapshot: serverSnapshot({ server: { ownerGuid: guid("user", LOCAL) } }) }),
      /ownerGuid/,
    );
    refuses(
      activity("server.snapshot", { snapshot: serverSnapshot({ server: { ownerGuid: guid("user", OTHER) } }) }),
      /ownerGuid/,
    );
    refuses(
      activity("server.snapshot", { snapshot: serverSnapshot({ channel: { createdByGuid: guid("user", LOCAL) } }) }),
      /createdByGuid/,
    );
    // an owner whose account is gone
    assert.ok(check(activity("server.snapshot", { snapshot: serverSnapshot({ server: { ownerGuid: null } }) })));
  });

  it("refuses bad permission masks and lists that are too long", () => {
    refuses(
      activity("server.snapshot", { snapshot: serverSnapshot({ role: { serverPermissionMask: "zz" } }) }),
      /mask/,
    );
    refuses(
      activity("server.snapshot", { snapshot: serverSnapshot({ role: { serverPermissionMask: "1".repeat(17) } }) }),
      /mask/,
    );
    const crowd = Array.from({ length: MAX_GROUP_CONVERSATION_MEMBERS + 1 }, () => guid("user"));
    refuses(activity("channel.removed", { channelGuid: guid("channel"), userGuids: crowd }), /userGuids/);
    assert.throws(
      () => requestBodies.inbox({ activities: Array.from({ length: 101 }, () => ({})) }, ctx(), ""),
      SchemaError,
    );
  });

  it("only takes a message named by its channel's owner or its author's own instance", () => {
    const remoteAuthor = user(guid("user"));
    const otherAuthor = user(guid("user", OTHER));
    const send = (wire: any, author: any) => activity("message.created", { message: wire, author });

    assert.ok(check(send(message({ authorGuid: remoteAuthor.guid }), remoteAuthor)));
    // written by someone on other.example, who named it there
    assert.ok(check(send(message({ guid: guid("message", OTHER), authorGuid: otherAuthor.guid }), otherAuthor)));
    refuses(send(message({ guid: guid("message", OTHER), authorGuid: remoteAuthor.guid }), remoteAuthor), /guid/);
    refuses(send(message({ guid: guid("message", LOCAL), authorGuid: otherAuthor.guid }), otherAuthor), /guid/);
    // a message in a channel the sender doesn't own
    refuses(send(message({ channelGuid: guid("channel", OTHER), authorGuid: remoteAuthor.guid }), remoteAuthor));
    refuses(send(message({ authorGuid: remoteAuthor.guid }), otherAuthor), /author/);
    refuses(send(message({ authorGuid: remoteAuthor.guid, content: "x".repeat(100_001) }), remoteAuthor), /content/);
  });

  it("takes a deleted account's message from its channel's owner, and leaves out a message it can't take", () => {
    const answer = (messages: unknown[]) => ({ messages, users: [] });
    // the owner's record of a message whose author has since gone: by nobody, with the owner's files only
    const orphan = message({ authorGuid: null, attachments: [] });
    const [taken] = checkResponse("messages", REMOTE, LOCAL, answer([orphan])).messages;
    assert.equal(taken.authorGuid, null);
    const elsewhereFile = { guid: guid("media", OTHER), type: "MESSAGE_ATTACHMENT", extension: "png", size: 10 };
    const unusable = [
      message({ authorGuid: undefined }),
      message({ authorGuid: null, invite: { guid: guid("invite") } }),
      message({ authorGuid: null, attachments: [elsewhereFile] }),
      message({ channelGuid: guid("channel", OTHER) }),
    ];
    const dropped: string[] = [];
    const kept = checkResponse("messages", REMOTE, LOCAL, answer([orphan, ...unusable]), dropped).messages;
    assert.deepEqual(
      kept.map((entry) => entry.guid),
      [orphan.guid],
    );
    assert.equal(dropped.length, unusable.length);
    assert.match(dropped[0], /authorGuid/);
    // still refused as a live message, which always has its author
    refuses(activity("message.created", { message: orphan, author: null }), /author/);
  });

  it("only takes friendship and profile changes from the person they are about, toward one of ours", () => {
    const bob = user(guid("user"));
    const alice = guid("user", LOCAL);
    const friendshipGuid = guid("friendship");
    const request = (payload: object, actor: string) =>
      activity("friend.requested", { from: bob, toGuid: alice, friendshipGuid, ...payload }, actor);
    assert.ok(check(request({}, bob.guid)));
    refuses(request({}, guid("user")), /from\.guid/);
    refuses(request({ toGuid: guid("user", OTHER) }, bob.guid), /toGuid/);
    // the asker's instance names the friendship
    refuses(request({ friendshipGuid: guid("friendship", LOCAL) }, bob.guid), /friendshipGuid/);
    refuses(activity("friend.removed", { byGuid: bob.guid, otherGuid: alice, friendshipGuid: null }, null), /byGuid/);
    refuses(activity("user.updated", { user: user(guid("user", OTHER)) }, bob.guid));
  });

  it("checks other instances' answers to our requests the same way", () => {
    assert.ok(checkResponse("user", REMOTE, LOCAL, { user: user(guid("user")) }));
    assert.throws(() => checkResponse("user", REMOTE, LOCAL, { user: user(guid("user", OTHER)) }), SchemaError);
    assert.throws(
      () => checkResponse("voiceToken", REMOTE, LOCAL, { serverUrl: "wss://lk.remote.example", roomName: "x" }),
      /participantToken/,
    );
    assert.throws(
      () => checkResponse("message", REMOTE, LOCAL, { message: message({ channelGuid: guid("channel", OTHER) }) }),
      SchemaError,
    );
  });

  it("accepts bounded public profile CSS but rejects unsafe CSS and drops private preferences", () => {
    const bob = user(guid("user"));
    const profile = {
      pronouns: "they/them",
      bio: "Hello",
      primaryColor: "#5865f2",
      accentColor: null,
      customCss: ".profile-bio { color: red; }",
      searchVisibility: "everyone",
      privateNote: "must not travel",
    };
    const result: any = check(activity("user.updated", { user: { ...bob, profile } }, bob.guid));
    assert.equal(result.payload.user.profile.customCss, profile.customCss);
    assert.equal(result.payload.user.profile.searchVisibility, undefined);
    assert.equal(result.payload.user.profile.privateNote, undefined);
    for (const customCss of [
      "@import 'https://example.com/style.css';",
      ".profile { background: url(https://example.com/a); }",
      "x".repeat(65537),
    ]) {
      refuses(
        activity("user.updated", { user: { ...bob, profile: { ...profile, customCss } } }, bob.guid),
        /customCss/,
      );
    }
    assert.equal(
      (check(activity("user.updated", { user: { ...bob, profile: null } }, bob.guid)) as any).payload.user.profile,
      null,
    );
    assert.equal((check(activity("user.updated", { user: bob }, bob.guid)) as any).payload.user.profile, undefined);
  });

  it("checks request bodies, and the GUIDs in them", () => {
    assert.throws(() => requestBodies.conversationMembers({ userGuids: [] }, ctx(), ""), /userGuids/);
    assert.throws(() => requestBodies.voiceToken({ channelGuid: guid("channel") }, ctx(), ""), /belong to this/);
    const named = guid("message");
    assert.deepEqual(requestBodies.sendMessage({ guid: named, content: "hi", extra: true }, ctx(), ""), {
      guid: named,
      content: "hi",
      replyToGuid: undefined,
      urgent: undefined,
      attachments: undefined,
      inviteGuid: undefined,
    });
  });

  it("checks AFK requests for owner or caller-hosted channels and rejects non-boolean state", () => {
    const channelGuid = guid("channel", LOCAL);
    assert.deepEqual(requestBodies.voiceAfk({ channelGuid, isAfk: true, userId: 123 }, ctx(), ""), {
      channelGuid,
      isAfk: true,
    });
    const remoteChannel = guid("channel");
    assert.equal(
      requestBodies.voiceAfk({ channelGuid: remoteChannel, isAfk: true }, ctx(), "").channelGuid,
      remoteChannel,
    );
    for (const isAfk of [undefined, null, "true", 1]) {
      assert.throws(() => requestBodies.voiceAfk({ channelGuid, isAfk }, ctx(), ""), /isAfk/);
      assert.throws(() => checkResponse("voiceAfk", REMOTE, LOCAL, { isAfk }), /isAfk/);
    }
    assert.deepEqual(checkResponse("voiceAfk", REMOTE, LOCAL, { isAfk: false, userId: 123 }), { isAfk: false });
  });
});

function ctx() {
  return { origin: REMOTE, local: LOCAL, actor: null };
}
