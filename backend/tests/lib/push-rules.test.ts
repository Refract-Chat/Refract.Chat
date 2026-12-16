import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { DEFAULT_PUSH_PREFERENCES, type IPushPreferences } from "@refract-chat/sdk";

import { callPushAllowed, isAwayForPush, messagePushKind, type IMessagePushRecipient } from "../../src/lib/pushRules";

const NOW = Date.parse("2026-10-15T12:00:00Z");
const ME = 7;
const minutes = (count: number) => count * 60_000;

const recipient = (
  changes: Partial<IMessagePushRecipient> = {},
  preferences: Partial<IPushPreferences> = {},
): IMessagePushRecipient => ({
  userId: ME,
  preferences: { ...DEFAULT_PUSH_PREFERENCES, ...preferences },
  status: "online",
  mutedSender: false,
  blocked: false,
  alreadyRead: false,
  ...changes,
});

const direct = { serverId: null, mentionUserIds: null };
const server = (changes = {}) => ({ serverId: 1, mentionUserIds: null, ...changes });
const mentioningMe = server({ mentionUserIds: [ME], mentionDirectUserIds: [ME], mentionRoleUserIds: [] });

describe("push rules", () => {
  it("waits until every client has been idle for the chosen time", () => {
    assert.equal(isAwayForPush(recipient(), NOW), true, "nothing connected");
    assert.equal(isAwayForPush(recipient({ lastActiveAt: NOW - minutes(4) }), NOW), false);
    assert.equal(isAwayForPush(recipient({ lastActiveAt: NOW - minutes(5) }), NOW), true);
    assert.equal(isAwayForPush(recipient({ lastActiveAt: NOW }, { afterIdleMinutes: 0 }), NOW), true);
    assert.equal(isAwayForPush(recipient({ lastActiveAt: NOW - minutes(20) }, { afterIdleMinutes: 30 }), NOW), false);
  });

  it("DND overrides every push preference, while Busy still permits notifications", () => {
    assert.equal(messagePushKind(direct, recipient(), NOW), "message");
    assert.equal(messagePushKind(direct, recipient({ lastActiveAt: NOW }), NOW), null);
    assert.equal(messagePushKind(direct, recipient({ status: "dnd" }), NOW), null);
    assert.equal(messagePushKind(direct, recipient({ status: "dnd" }, { duringDnd: true }), NOW), null);
    assert.equal(messagePushKind(direct, recipient({ status: "busy" }), NOW), "message");
    assert.equal(
      messagePushKind(mentioningMe, recipient({ status: "dnd" }, { duringDnd: true, serverMessages: "all" }), NOW),
      null,
    );
    assert.equal(messagePushKind(direct, recipient({}, { directMessages: false }), NOW), null);
    assert.equal(messagePushKind(direct, recipient({}, { enabled: false }), NOW), null);
  });

  it("never pushes from someone muted or blocked, or what was already read", () => {
    for (const changes of [{ mutedSender: true }, { blocked: true }, { alreadyRead: true }])
      assert.equal(messagePushKind(direct, recipient(changes), NOW), null, JSON.stringify(changes));
  });

  it("leaves out people a message's mentions do not reach, as unread counts do", () => {
    assert.equal(messagePushKind({ serverId: null, mentionUserIds: [8] }, recipient(), NOW), null);
    assert.equal(messagePushKind({ serverId: null, mentionUserIds: [ME] }, recipient(), NOW), "message");
  });

  it("pushes server mentions by default, and other server messages only when asked", () => {
    assert.equal(messagePushKind(mentioningMe, recipient(), NOW), "mention");
    assert.equal(messagePushKind(server(), recipient(), NOW), null);
    assert.equal(messagePushKind(server(), recipient({}, { serverMessages: "all" }), NOW), "message");
    assert.equal(messagePushKind(mentioningMe, recipient({}, { serverMessages: "none" }), NOW), null);
  });

  it("follows the server's and channel's own notification settings", () => {
    const serverSetting = (changes = {}) => ({
      serverId: 1,
      muted: false,
      mutedUntil: null,
      level: "all" as const,
      suppressEveryone: false,
      suppressRoles: false,
      ...changes,
    });
    const all = { serverMessages: "all" as const };
    assert.equal(messagePushKind(mentioningMe, recipient({ server: serverSetting({ muted: true }) }), NOW), null);
    assert.equal(
      messagePushKind(server(), recipient({ server: serverSetting({ level: "mentions" }) }, all), NOW),
      null,
    );
    const everyone = server({
      mentionUserIds: [ME],
      mentionDirectUserIds: [],
      mentionRoleUserIds: [],
      mentionEveryone: true,
    });
    assert.equal(messagePushKind(everyone, recipient(), NOW), "mention");
    assert.equal(
      messagePushKind(everyone, recipient({ server: serverSetting({ suppressEveryone: true }) }), NOW),
      null,
    );
  });

  it("rings phones for calls with the same away and busy rules", () => {
    assert.equal(callPushAllowed(recipient(), NOW), true);
    assert.equal(callPushAllowed(recipient({ lastActiveAt: NOW }), NOW), false);
    assert.equal(callPushAllowed(recipient({ status: "dnd" }), NOW), false);
    assert.equal(callPushAllowed(recipient({ status: "dnd" }, { duringDnd: true }), NOW), false);
    assert.equal(callPushAllowed(recipient({ status: "busy" }), NOW), true);
    assert.equal(callPushAllowed(recipient({}, { calls: false }), NOW), false);
  });

  it("ringing all devices bypasses only call idle suppression", () => {
    const active = { lastActiveAt: NOW };
    const allDevices = { ringAllDevices: true };
    assert.equal(callPushAllowed(recipient(active, allDevices), NOW), true);
    assert.equal(messagePushKind(direct, recipient(active, allDevices), NOW), null);
    assert.equal(callPushAllowed(recipient({ ...active, status: "dnd" }, allDevices), NOW), false);
    assert.equal(callPushAllowed(recipient(active, { ...allDevices, enabled: false }), NOW), false);
    assert.equal(callPushAllowed(recipient(active, { ...allDevices, calls: false }), NOW), false);
  });
});
