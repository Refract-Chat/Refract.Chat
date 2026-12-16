import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { test } from "node:test";
import {
  PUSH_DELIVERY_FIELDS,
  PUSH_PAYLOAD_AAD,
  PUSH_PAYLOAD_VERSION,
  PushAction,
  PushCategory,
  PushChannel,
  PushSound,
  encodePushKey,
  encryptPushPayload,
} from "@refract-chat/sdk";
import { configurePushCategories, pushCategoryActions } from "../src/lib/pushCategories.ts";
import {
  CALL_RING_SECONDS,
  dismissPresentedPushEvent,
  encryptedPayloadOf,
  isEventPush,
  markPushEventHandled,
  openPush,
  parsePushTarget,
  presentPush,
  pushEventIdentifier,
  pushEventKey,
  pushEventTime,
  pushMessageIdentifier,
  pushTargetMatchesSession,
} from "../src/lib/pushTarget.ts";

const { expo: appConfig } = JSON.parse(await readFile(new URL("../app.json", import.meta.url), "utf8"));
const [, notificationConfig] = appConfig.plugins.find((plugin) => plugin[0] === "expo-notifications");

const message = {
  type: "message",
  instanceUrl: "https://chat.example.test",
  userId: 7,
  channelId: 10,
  serverId: 2,
  messageId: 30,
};

test("notification destinations accept native numbers and FCM strings", () => {
  assert.deepEqual(parsePushTarget(message), message);
  assert.deepEqual(
    parsePushTarget({ ...message, userId: "7", channelId: "10", serverId: "2", messageId: "30" }),
    message,
  );
  assert.equal(parsePushTarget({ ...message, type: "mention" }).type, "mention");
  assert.equal(parsePushTarget({ ...message, type: "incoming_call", serverId: null }).serverId, null);
  // a test notification leads nowhere in particular
  assert.equal(parsePushTarget({ ...message, type: "test", channelId: undefined }).channelId, undefined);
  assert.equal(parsePushTarget({ ...message, channelId: undefined }), null);
  assert.equal(parsePushTarget({ ...message, sentAt: 1700000000000 }).sentAt, 1700000000000);
});

test("malformed payloads and arbitrary link actions cannot navigate", () => {
  for (const data of [
    null,
    [],
    {},
    { ...message, type: "button.open_link" },
    { ...message, channelId: -1 },
    { ...message, channelId: "1.5" },
    { ...message, userId: true },
    { ...message, serverId: "bad" },
    { ...message, messageId: "0" },
    { ...message, channelId: Number.MAX_SAFE_INTEGER + 1 },
    { ...message, instanceUrl: "javascript:alert(1)" },
    { ...message, instanceUrl: "https://user:pass@chat.example.test" },
  ])
    assert.equal(parsePushTarget(data), null);
});

test("notification navigation is scoped to the current account and instance", () => {
  const target = parsePushTarget(message);
  assert.equal(pushTargetMatchesSession(target, "https://CHAT.example.test/", 7), true);
  assert.equal(pushTargetMatchesSession(target, "https://chat.example.test", 8), false);
  assert.equal(pushTargetMatchesSession(target, "https://other.example.test", 7), false);
});

test("Android messages and mentions roll up by conversation, account and instance", () => {
  const key = (changes = {}) => pushMessageIdentifier(parsePushTarget({ ...message, ...changes }));
  assert.equal(key(), key({ messageId: 31, type: "mention" }), "one conversation card across message kinds");
  assert.equal(key(), key({ instanceUrl: "https://CHAT.example.test/" }));
  assert.notEqual(key(), key({ channelId: 11 }));
  assert.notEqual(key(), key({ userId: 8 }));
  assert.notEqual(key(), key({ instanceUrl: "https://another.example.test" }));
  assert.equal(key({ type: "incoming_call" }), undefined);
  assert.equal(key({ type: "test" }), undefined);
  assert.equal(key({ messageId: undefined, callStartedAt: 1000 }), undefined);
});

test("notification action deduplication accepts later messages in the same rolled-up card", () => {
  const handled = new Set();
  const identifier = pushMessageIdentifier(parsePushTarget(message));
  const first = pushEventKey(identifier, message);
  const later = pushEventKey(identifier, { ...message, messageId: 31 });
  assert.equal(markPushEventHandled(handled, first), true);
  assert.equal(markPushEventHandled(handled, first), false);
  assert.equal(markPushEventHandled(handled, later), true);
  for (let id = 0; id < 200; id++) markPushEventHandled(handled, `event-${id}`);
  assert.equal(handled.size, 128);
});

test("finishing a reply does not dismiss a newer message in the conversation", async () => {
  const identifier = pushMessageIdentifier(parsePushTarget(message));
  let latest = { ...message, messageId: 31 };
  const dismissed = [];
  const notifications = {
    async getPresentedNotificationsAsync() {
      return latest ? [{ request: { identifier, content: { data: latest } } }] : [];
    },
    async dismissNotificationAsync(id) {
      dismissed.push(id);
    },
  };
  await dismissPresentedPushEvent(notifications, identifier, message);
  assert.deepEqual(dismissed, []);
  await dismissPresentedPushEvent(notifications, identifier, latest);
  assert.deepEqual(dismissed, [identifier]);
  latest = null;
  await dismissPresentedPushEvent(notifications, identifier, message);
  assert.equal(dismissed.length, 1, "a swiped-away notification stays dismissed");
});

test("Android reply cleanup uses atomic native event dismissal without a later cancel-by-ID", async () => {
  const calls = [];
  const identifier = `${pushMessageIdentifier(parsePushTarget(message))}#event:30:1000`;
  await dismissPresentedPushEvent(
    {
      async getPresentedNotificationsAsync() {
        assert.fail("native event handling must not query a stale snapshot");
      },
      async dismissNotificationAsync() {
        assert.fail("must not cancel a reused conversation identifier");
      },
    },
    identifier,
    message,
    (id, data) => {
      calls.push([id, data]);
      return true;
    },
  );
  assert.deepEqual(calls, [[identifier, message]]);
});

test("the notifications plugin bundles exactly the sounds pushes ask for", async () => {
  const sounds = [...new Set(Object.values(PushSound))].sort();
  assert.deepEqual(notificationConfig.sounds.map((path) => basename(path)).sort(), sounds);
  for (const path of notificationConfig.sounds) await access(new URL(path, new URL("../", import.meta.url)));
});

test("Android channels play the frontend's sounds", async () => {
  const channels = new Map();
  const categories = new Map();
  await configurePushCategories(
    {
      AndroidImportance: { HIGH: 4, MAX: 5 },
      async setNotificationChannelAsync(id, options) {
        channels.set(id, options);
      },
      async setNotificationCategoryAsync(id, actions) {
        categories.set(id, actions);
      },
    },
    "android",
  );
  assert.equal(notificationConfig.defaultChannel, PushChannel.MESSAGES);
  assert.deepEqual(
    [...channels].map(([id, { sound, importance }]) => [id, sound, importance]),
    [
      [PushChannel.MESSAGES, PushSound.MESSAGE, 4],
      [PushChannel.MENTIONS, PushSound.MENTION, 4],
      [PushChannel.CALLS, PushSound.INCOMING_CALL, 5],
      [PushChannel.EVENTS, PushSound.EVENT, 4],
    ],
  );
  assert.deepEqual([...categories.keys()], Object.values(PushCategory));
});

test("messages and mentions take a reply that needs the phone unlocked; calls answer or decline", () => {
  const actions = new Map(pushCategoryActions());
  for (const category of [PushCategory.MESSAGE, PushCategory.MENTION]) {
    const [reply, open] = actions.get(category);
    assert.equal(reply.identifier, PushAction.REPLY);
    assert.ok(reply.textInput);
    assert.deepEqual(reply.options, { opensAppToForeground: false, isAuthenticationRequired: true });
    assert.equal(open.identifier, PushAction.OPEN);
  }
  const [answer, decline] = actions.get(PushCategory.INCOMING_CALL);
  assert.deepEqual([answer.identifier, answer.options.opensAppToForeground], [PushAction.ANSWER, true]);
  assert.deepEqual([decline.identifier, decline.options.opensAppToForeground], [PushAction.DECLINE, false]);
});

test("an invitation is answered and a reminder put off from the notification, without opening the app", () => {
  const actions = new Map(pushCategoryActions());
  const invitation = actions.get(PushCategory.EVENT_INVITATION);
  assert.deepEqual(
    invitation.map((action) => [action.identifier, action.buttonTitle]),
    [
      [PushAction.EVENT_ACCEPT, "Accept"],
      [PushAction.EVENT_TENTATIVE, "Tentative"],
      [PushAction.EVENT_DECLINE, "Decline"],
    ],
  );
  // an answer speaks for the account, so it needs the phone unlocked, as a reply does
  for (const action of invitation) {
    assert.equal(action.options.opensAppToForeground, false);
    assert.equal(action.options.isAuthenticationRequired, true);
  }
  const [view, snooze, dismiss] = actions.get(PushCategory.EVENT_REMINDER);
  assert.deepEqual([view.identifier, view.options.opensAppToForeground], [PushAction.OPEN, true]);
  assert.deepEqual([snooze.identifier, snooze.options.opensAppToForeground], [PushAction.REMINDER_SNOOZE, false]);
  assert.deepEqual([dismiss.identifier, dismiss.options.opensAppToForeground], [PushAction.REMINDER_DISMISS, false]);
  // within five minutes of the start there is nothing left to snooze to
  assert.deepEqual(
    actions.get(PushCategory.EVENT_REMINDER_FINAL).map((action) => action.identifier),
    [PushAction.OPEN, PushAction.REMINDER_DISMISS],
  );
  // Android shows at most three buttons on a notification
  for (const [category, buttons] of actions) assert.ok(buttons.length <= 3, category);
});

test("iOS registers categories without configuring Android channels", async () => {
  const categories = [];
  await configurePushCategories(
    {
      async setNotificationChannelAsync() {
        assert.fail("iOS does not use Android channels");
      },
      async setNotificationCategoryAsync(id) {
        categories.push(id);
      },
    },
    "ios",
  );
  assert.deepEqual(categories, Object.values(PushCategory));
});

const KEY = encodePushKey(Uint8Array.from({ length: 32 }, (_, index) => index + 7));
const session = { instanceUrl: "https://chat.example.test", userId: 7 };
const sealed = (changes = {}) =>
  encryptPushPayload(KEY, {
    v: 1,
    ...message,
    title: "alice",
    body: "are we still on?",
    sentAt: Date.now(),
    ...changes,
  });

test("an encrypted push opens only with this sign-in's key, for this account and instance", () => {
  const data = { [PUSH_DELIVERY_FIELDS.payload]: sealed(), instance: "chat.example.test" };
  assert.equal(encryptedPayloadOf(data), data.payload);
  assert.equal(encryptedPayloadOf(message), null);
  assert.equal(openPush(KEY, data.payload, session).body, "are we still on?");
  assert.equal(openPush(encodePushKey(new Uint8Array(32)), data.payload, session), null, "an earlier sign-in's key");
  assert.equal(openPush(KEY, data.payload, { ...session, userId: 8 }), null, "another account");
  assert.equal(openPush(KEY, sealed({ instanceUrl: "https://other.example.test" }), session), null);
});

test("an opened push becomes a notification with its kind's buttons, sound and channel", () => {
  const show = (changes) => presentPush(openPush(KEY, sealed(changes), session));
  assert.deepEqual(
    [show({}).categoryIdentifier, show({}).channelId, show({}).sound],
    [PushCategory.MESSAGE, PushChannel.MESSAGES, PushSound.MESSAGE],
  );
  assert.equal(show({ type: "mention" }).categoryIdentifier, PushCategory.MENTION);
  const ringing = show({ type: "incoming_call", serverId: null, body: "Incoming call" });
  assert.deepEqual(
    [ringing.categoryIdentifier, ringing.channelId, ringing.sound, ringing.body],
    [PushCategory.INCOMING_CALL, PushChannel.CALLS, PushSound.INCOMING_CALL, "Incoming call"],
  );
  const { data } = show({});
  assert.deepEqual(data, { ...message, sentAt: data.sentAt });
  assert.equal("title" in data, false, "the text isn't kept in the notification's data");
});

test("an event invitation or reminder leads to its event and carries what its buttons act on", () => {
  const invitation = {
    type: "event_invitation",
    instanceUrl: "https://chat.example.test",
    userId: 7,
    serverId: 2,
    eventId: 9,
    invitationId: 12,
  };
  const reminder = { ...invitation, type: "event_reminder", invitationId: undefined, reminderId: 31 };
  assert.deepEqual(parsePushTarget(invitation), invitation);
  // FCM delivers every field as a string
  assert.deepEqual(
    parsePushTarget({ ...invitation, userId: "7", serverId: "2", eventId: "9", invitationId: "12" }),
    invitation,
  );
  assert.deepEqual(parsePushTarget(reminder), {
    type: "event_reminder",
    instanceUrl: "https://chat.example.test",
    userId: 7,
    serverId: 2,
    eventId: 9,
    reminderId: 31,
  });
  for (const broken of [
    { ...invitation, invitationId: undefined },
    { ...invitation, eventId: undefined },
    { ...invitation, serverId: null },
    { ...invitation, eventId: "nine" },
    { ...reminder, reminderId: 0 },
    { ...reminder, reminderId: undefined },
  ]) {
    assert.equal(parsePushTarget(broken), null, JSON.stringify(broken));
  }
  // a message never carries event fields into its data
  assert.deepEqual(parsePushTarget({ ...message, eventId: 9, invitationId: 12, reminderId: 31 }), message);
  assert.ok(isEventPush("event_invitation") && isEventPush("event_reminder") && !isEventPush("message"));

  // one notification for each invitation and each reminder, for each account
  const id = (target) => pushEventIdentifier(parsePushTarget(target));
  assert.ok(id(invitation));
  assert.notEqual(id(invitation), id({ ...invitation, invitationId: 13 }));
  assert.notEqual(id(invitation), id({ ...invitation, userId: 8 }));
  assert.notEqual(id(invitation), id({ ...reminder, reminderId: 12 }));
  assert.equal(id(message), undefined);
});

test("event pushes show their own buttons, and an invitation says when in the phone's own words", () => {
  const event = (changes) =>
    presentPush(
      openPush(
        KEY,
        sealed({ channelId: undefined, messageId: undefined, serverId: 2, eventId: 9, ...changes }),
        session,
      ),
    );
  const start = new Date(2026, 11, 5, 18, 30);
  const invitation = event({
    type: "event_invitation",
    invitationId: 12,
    body: "alice invited you to Quiz night",
    startsAt: start.toISOString(),
    allDay: false,
  });
  assert.deepEqual(
    [invitation.categoryIdentifier, invitation.channelId, invitation.sound],
    [PushCategory.EVENT_INVITATION, PushChannel.EVENTS, PushSound.EVENT],
  );
  // the instance sends the moment; this phone's timezone and language word it
  const when = start.toLocaleString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  assert.equal(invitation.body, `alice invited you to Quiz night · ${when}`);
  assert.deepEqual(invitation.data, {
    type: "event_invitation",
    instanceUrl: "https://chat.example.test",
    userId: 7,
    serverId: 2,
    eventId: 9,
    invitationId: 12,
    sentAt: invitation.data.sentAt,
  });
  // an all-day event is the date as written, whatever the phone's timezone
  assert.equal(
    pushEventTime({ startsAt: "2026-12-05T00:00:00.000Z", allDay: true }),
    `${new Date(2026, 11, 5).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}, all day`,
  );
  // a preview that hides details sends no time, and none is made up
  assert.equal(
    event({ type: "event_invitation", invitationId: 12, body: "Open Refract to see it." }).body,
    "Open Refract to see it.",
  );
  assert.equal(pushEventTime({ startsAt: "soon" }), null);
  assert.equal(pushEventTime({}), null);

  const reminder = event({
    type: "event_reminder",
    reminderId: 31,
    canSnooze: true,
    body: "Quiz night starts in 15 minutes",
  });
  assert.deepEqual(
    [reminder.categoryIdentifier, reminder.channelId, reminder.sound, reminder.body],
    [PushCategory.EVENT_REMINDER, PushChannel.EVENTS, PushSound.EVENT, "Quiz night starts in 15 minutes"],
  );
  const final = event({ type: "event_reminder", reminderId: 31, canSnooze: false });
  assert.equal(final.categoryIdentifier, PushCategory.EVENT_REMINDER_FINAL);
  // snoozed, the later reminder replaces the one it was snoozed from
  assert.ok(reminder.identifier);
  assert.equal(final.identifier, reminder.identifier);
});

test("sender avatars reach the native message presenter without becoming navigation data", () => {
  const sender = { id: 12, name: "Alice", avatarUrl: "https://chat.example.test/alice.png" };
  const shown = presentPush(
    openPush(KEY, sealed({ sender, conversationTitle: "Project team", preview: "full" }), session),
  );
  assert.deepEqual(shown.data.sender, sender);
  assert.equal(shown.data.conversationTitle, "Project team");
  assert.equal(shown.data.preview, "full");
  assert.equal(shown.identifier, pushMessageIdentifier(parsePushTarget(message)));
  assert.equal("sender" in parsePushTarget(shown.data), false);
  assert.equal("conversationTitle" in parsePushTarget(shown.data), false);
  assert.equal("body" in shown.data, false);
});

test("hidden previews cannot show sender or conversation metadata, including from a malformed payload", () => {
  const payload = openPush(KEY, sealed(), session);
  const shown = presentPush({
    ...payload,
    preview: "none",
    sender: { id: 12, name: "Alice", avatarUrl: "https://chat.example.test/alice.png" },
    conversationTitle: "Private group",
  });
  assert.equal(shown.data.preview, "none");
  assert.equal("sender" in shown.data, false);
  assert.equal("conversationTitle" in shown.data, false);
  assert.ok(shown.identifier, "anonymous messages can still share their conversation card");
});

test("a call that arrives after it could still be ringing shows as missed", () => {
  const late = presentPush(
    openPush(
      KEY,
      sealed({ type: "incoming_call", serverId: null, sentAt: Date.now() - (CALL_RING_SECONDS + 5) * 1000 }),
      session,
    ),
  );
  assert.deepEqual([late.body, late.data.type, late.channelId], ["Missed call", "message", PushChannel.MESSAGES]);
});

test("the iOS notification service extension agrees with the app and SDK", async () => {
  const swift = await readFile(
    new URL("../ios-extensions/NotificationService/NotificationService.swift", import.meta.url),
    "utf8",
  );
  const constant = (name) => new RegExp(`static let ${name} = "?([^"\\n]+)"?`).exec(swift)?.[1];
  // storage.ts needs the native modules, so its constant is read rather than imported
  const storage = await readFile(new URL("../src/lib/storage.ts", import.meta.url), "utf8");
  const [, service, name] = /PUSH_KEY_ITEM = \{ service: "([^"]+)", name: "([^"]+)" \}/.exec(storage);
  const PUSH_KEY_ITEM = { service, name };
  assert.equal(constant("aad"), PUSH_PAYLOAD_AAD);
  assert.equal(Number(constant("payloadVersion")), PUSH_PAYLOAD_VERSION);
  assert.equal(constant("keychainService"), `${PUSH_KEY_ITEM.service}:no-auth`);
  assert.equal(constant("keychainAccount"), PUSH_KEY_ITEM.name);
  assert.equal(constant("payloadField"), PUSH_DELIVERY_FIELDS.payload);
  assert.equal(Number(constant("callRingSeconds")), CALL_RING_SECONDS);
  assert.equal(constant("categoryMessage"), PushCategory.MESSAGE);
  assert.equal(constant("categoryMention"), PushCategory.MENTION);
  assert.equal(constant("categoryIncomingCall"), PushCategory.INCOMING_CALL);
  assert.equal(constant("soundMessage"), PushSound.MESSAGE);
  assert.equal(constant("soundMention"), PushSound.MENTION);
  assert.equal(constant("soundIncomingCall"), PushSound.INCOMING_CALL);
  assert.equal(constant("categoryEventInvitation"), PushCategory.EVENT_INVITATION);
  assert.equal(constant("categoryEventReminder"), PushCategory.EVENT_REMINDER);
  assert.equal(constant("categoryEventReminderFinal"), PushCategory.EVENT_REMINDER_FINAL);
  assert.equal(constant("soundEvent"), PushSound.EVENT);
  // each kind of event push gets its buttons; a kind the extension does not know shows as a plain notification
  for (const type of ["event_invitation", "event_reminder"]) assert.ok(swift.includes(`case "${type}":`), type);
});
