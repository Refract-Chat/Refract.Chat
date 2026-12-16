import assert from "node:assert/strict";
import { describe, it } from "mocha";

import {
  effectiveNotificationLevel,
  isChannelMuted,
  isMentionFor,
  isMuteActive,
  shouldNotifyForServerMessage,
} from "../src/notifications";
import { CHANNEL_PERMISSION_KINDS, channelPermissionLabel, channelPermissionsFor } from "../src/permissionCatalog";
import { channelPermissions } from "../src/types/permissions";
import type { IChannelNotificationSetting, IServerNotificationSetting } from "../src/types/api.base";

const ME = 7;
const NOW = Date.parse("2026-09-24T12:00:00Z");

const server = (changes: Partial<IServerNotificationSetting> = {}): IServerNotificationSetting => ({
  serverId: 1,
  muted: false,
  mutedUntil: null,
  level: "all",
  suppressEveryone: false,
  suppressRoles: false,
  ...changes,
});

const channel = (changes: Partial<IChannelNotificationSetting> = {}): IChannelNotificationSetting => ({
  channelId: 10,
  serverId: 1,
  muted: false,
  mutedUntil: null,
  level: null,
  ...changes,
});

const plain = { mentionUserIds: null };
const named = { mentionUserIds: [ME, 8], mentionDirectUserIds: [ME], mentionRoleUserIds: [], mentionEveryone: false };
const byRole = {
  mentionUserIds: [ME, 8],
  mentionDirectUserIds: [],
  mentionRoleUserIds: [ME, 8],
  mentionEveryone: false,
};
const byEveryone = { mentionUserIds: [ME, 8], mentionDirectUserIds: [], mentionRoleUserIds: [], mentionEveryone: true };
const byBoth = { mentionUserIds: [ME, 8], mentionDirectUserIds: [], mentionRoleUserIds: [ME], mentionEveryone: true };
const forSomeoneElse = {
  mentionUserIds: [8],
  mentionDirectUserIds: [8],
  mentionRoleUserIds: [],
  mentionEveryone: false,
};

describe("notification settings", () => {
  it("leaves calendar notification timing to private reminders rather than channel history", () => {
    assert.equal(
      shouldNotifyForServerMessage({ ...named, systemType: "calendar_event_reminder" }, ME, server(), channel(), NOW),
      false,
    );
    assert.equal(
      shouldNotifyForServerMessage({ ...named, systemType: "member_joined" }, ME, server(), channel(), NOW),
      true,
    );
    assert.equal(isMentionFor({ ...named }, ME, server()), true);
  });

  it("treats a mute as on until it runs out, and open-ended without an end", () => {
    assert.equal(isMuteActive(undefined, NOW), false);
    assert.equal(isMuteActive(server({ muted: true }), NOW), true);
    assert.equal(isMuteActive(server({ muted: true, mutedUntil: "2026-09-24T12:30:00Z" }), NOW), true);
    assert.equal(isMuteActive(server({ muted: true, mutedUntil: "2026-09-24T11:59:59Z" }), NOW), false);
    // an unreadable end keeps the quiet the user asked for
    assert.equal(isMuteActive(server({ muted: true, mutedUntil: "whenever" }), NOW), true);
    assert.equal(isMuteActive(server({ muted: false, mutedUntil: "2026-09-25T00:00:00Z" }), NOW), false);
  });

  it("mutes a channel when either it or its server is muted", () => {
    assert.equal(isChannelMuted(server({ muted: true }), undefined, NOW), true);
    assert.equal(isChannelMuted(undefined, channel({ muted: true }), NOW), true);
    assert.equal(isChannelMuted(server(), channel(), NOW), false);
  });

  it("counts a mention by reason, dropping the kinds a server suppresses", () => {
    assert.equal(isMentionFor(plain, ME), false);
    assert.equal(isMentionFor(forSomeoneElse, ME), false);

    assert.equal(isMentionFor(named, ME, server({ suppressEveryone: true, suppressRoles: true })), true);

    assert.equal(isMentionFor(byRole, ME), true);
    assert.equal(isMentionFor(byRole, ME, server({ suppressRoles: true })), false);

    assert.equal(isMentionFor(byEveryone, ME), true);
    assert.equal(isMentionFor(byEveryone, ME, server({ suppressEveryone: true })), false);

    // reached two ways: it still counts while either way is allowed
    assert.equal(isMentionFor(byBoth, ME, server({ suppressEveryone: true })), true);
    assert.equal(isMentionFor(byBoth, ME, server({ suppressRoles: true })), true);
    assert.equal(isMentionFor(byBoth, ME, server({ suppressEveryone: true, suppressRoles: true })), false);
  });

  it("counts every member of an older message's audience, sent before reasons were kept", () => {
    const legacy = { mentionUserIds: [ME] };
    assert.equal(isMentionFor(legacy, ME, server({ suppressEveryone: true, suppressRoles: true })), true);
  });

  it("applies server restrictions before channel preferences", () => {
    assert.equal(effectiveNotificationLevel(undefined, undefined), "all");
    assert.equal(effectiveNotificationLevel(server({ level: "mentions" }), channel()), "mentions");
    assert.equal(effectiveNotificationLevel(server({ level: "mentions" }), channel({ level: "all" })), "mentions");
  });

  it("notifies by level and suppresses all mentions while muted", () => {
    const notify = (message: any, s?: IServerNotificationSetting, c?: IChannelNotificationSetting) =>
      shouldNotifyForServerMessage(message, ME, s, c, NOW);

    assert.equal(notify(plain), true);
    assert.equal(notify(forSomeoneElse), false);

    assert.equal(notify(plain, server({ level: "mentions" })), false);
    assert.equal(notify(named, server({ level: "mentions" })), true);

    assert.equal(notify(named, server({ level: "nothing" })), false);
    assert.equal(notify(named, server(), channel({ level: "nothing" })), false);

    assert.equal(notify(plain, server({ muted: true })), false);
    assert.equal(notify(named, server({ muted: true })), false);
    assert.equal(notify(plain, server(), channel({ muted: true })), false);
    assert.equal(notify(plain, server({ muted: true, mutedUntil: "2026-09-24T11:00:00Z" })), true);

    // Suppressed broadcasts never raise a notification.
    assert.equal(notify(byEveryone, server({ suppressEveryone: true })), false);
    assert.equal(notify(byEveryone, server({ suppressEveryone: true, level: "mentions" })), false);
    assert.equal(notify(byEveryone, server({ suppressEveryone: true, muted: true })), false);
  });

  it("keeps all mention types quiet under server and channel restrictions", () => {
    for (const message of [named, byRole, byEveryone, byBoth, { mentionUserIds: [ME] }]) {
      for (const level of [null, "all", "mentions", "nothing"] as const) {
        assert.equal(
          shouldNotifyForServerMessage(message, ME, server({ muted: true }), channel({ level }), NOW),
          false,
        );
        assert.equal(
          shouldNotifyForServerMessage(message, ME, server({ level: "nothing" }), channel({ level }), NOW),
          false,
        );
      }
      assert.equal(shouldNotifyForServerMessage(message, ME, server(), channel({ muted: true }), NOW), false);
      assert.equal(shouldNotifyForServerMessage(message, ME, server(), channel({ level: "nothing" }), NOW), false);
      assert.equal(
        shouldNotifyForServerMessage(
          message,
          ME,
          server(),
          channel({ muted: true, mutedUntil: "2026-09-24T12:00:00Z" }),
          NOW,
        ),
        true,
      );
    }
    assert.equal(
      shouldNotifyForServerMessage(plain, ME, server({ level: "mentions" }), channel({ level: "all" }), NOW),
      false,
    );
    assert.equal(
      shouldNotifyForServerMessage(byRole, ME, server({ suppressRoles: true }), channel({ level: "all" }), NOW),
      false,
    );
  });

  it("gives every channel permission a kind of channel and a label", () => {
    for (const permission of Object.keys(channelPermissions)) {
      assert.ok(permission in CHANNEL_PERMISSION_KINDS, `${permission} has no channel kind`);
      assert.notEqual(channelPermissionLabel(permission as any).label, permission, `${permission} has no label`);
    }
    assert.ok(channelPermissionsFor("text").includes("send_messages"));
    assert.ok(!channelPermissionsFor("text").includes("speak"));
    assert.ok(channelPermissionsFor("voice").includes("view_channel"));
  });
});
