import assert from "node:assert/strict";
import type http from "node:http";
import { mock } from "node:test";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import {
  decryptPushPayload,
  encodePushKey,
  MediaType,
  PUSH_PAYLOAD_MAX_BYTES,
  pushPayloadSize,
  type IPushPayload,
  type IPushRelayRequest,
  type IPushRelayResult,
} from "@refract-chat/sdk";

import database from "../../models";
import storage from "../../src/redis/redis";
import CalendarService from "../../src/services/calendar";
import ChannelService from "../../src/services/channel";
import NotificationSettingService from "../../src/services/notificationSetting";
import PushService from "../../src/services/push";
import ServerMemberService from "../../src/services/serverMember";
import PushRelayService, { PushRelayError } from "../../src/services/pushRelay";
import SocketService from "../../src/services/socket";
import { generateGuid } from "../../src/lib/utils";
import { apiFetch, befriend, createTestLogin, createTestServer, createTestUser } from "../helpers";

const KEY = encodePushKey(Uint8Array.from({ length: 32 }, (_, index) => 200 - index));
const DEVICE_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

describe("push delivery", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let alice: { id: number; guid: string; username: string; token: string };
  let bob: { id: number; guid: string; username: string; token: string };
  let dm: { id: number };
  let requests: IPushRelayRequest[];
  let respond: (request: IPushRelayRequest) => IPushRelayResult[];

  const pushes = () =>
    requests.flatMap((request) =>
      request.pushes.map((push) => ({ push, payload: decryptPushPayload(KEY, push.payload) as IPushPayload })),
    );
  const send = async (from: { token: string }, channelId: number, content: string) => {
    const { res } = await apiFetch(baseUrl, `/message/channel/${channelId}`, {
      method: "POST",
      token: from.token,
      body: { content },
    });
    assert.equal(res.status, 200);
    await PushService.idle();
  };
  const setPreferences = async (preferences: Record<string, unknown>) => {
    const { res } = await apiFetch(baseUrl, "/user/preferences", {
      method: "PATCH",
      token: bob.token,
      body: { preferences },
    });
    assert.equal(res.status, 200);
  };
  const makeServer = async () => {
    const { json } = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: alice.token,
      body: { name: "push server" },
    });
    await ServerMemberService.addMember(json.server.id, bob.id);
    const channels = await apiFetch(baseUrl, `/channel/server/${json.server.id}`, { token: alice.token });
    return { serverId: json.server.id as number, channelId: channels.json.channels[0].id as number };
  };

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => httpServer.close());
  beforeEach(async () => {
    alice = await createTestUser("delivery-alice@test.com");
    bob = await createTestUser("delivery-bob@test.com");
    const login = await createTestLogin(bob.id, { persistent: true });
    bob = { ...bob, token: login.token };
    const { res } = await apiFetch(baseUrl, "/notifications/devices", {
      method: "POST",
      token: bob.token,
      body: {
        deviceId: DEVICE_ID,
        platform: "android",
        applicationId: "chat.refract.app",
        token: "bob-fcm-token",
        encryptionKey: KEY,
      },
    });
    assert.equal(res.status, 200);
    // bob takes direct messages, and calls, only from friends
    await befriend(alice.id, bob.id);
    dm = await ChannelService.createPrivateChannel([alice.id, bob.id]);

    requests = [];
    respond = (request) =>
      request.pushes.map((push) => ({ deviceId: push.deviceId, platform: push.platform, status: "accepted" }));
    mock.method(PushRelayService, "isConfigured", async () => true);
    mock.method(PushRelayService, "push", async (request: IPushRelayRequest) => {
      requests.push(request);
      const results = respond(request);
      return {
        success: true,
        receiptStored: true,
        receipt: {
          id: "receipt",
          status: "complete",
          createdAt: "",
          completedAt: "",
          acceptedCount: results.filter((result) => result.status === "accepted").length,
          failedCount: results.filter((result) => result.status === "failed").length,
          results,
        },
      };
    });
  });
  afterEach(() => mock.restoreAll());

  it("pushes a direct message, encrypted so only the phone can read it", async () => {
    await send(alice, dm.id, "are we still on for tonight? ||it's a surprise||");
    const [{ push, payload }] = pushes();
    assert.equal(pushes().length, 1);
    assert.equal(push.deviceId, DEVICE_ID);
    assert.equal(payload.type, "message");
    assert.equal(payload.userId, bob.id);
    assert.equal(payload.channelId, dm.id);
    assert.equal(payload.serverId, null);
    assert.equal(payload.title, alice.username);
    assert.equal(payload.body, "are we still on for tonight? [spoiler]");
    assert.deepEqual(payload.sender, { id: alice.id, name: alice.username });
    assert.equal(payload.conversationTitle, undefined);
    assert.equal(payload.preview, "full");
    const body = JSON.stringify(requests);
    assert.equal(body.includes("tonight"), false, "the relay sees ciphertext only");
    assert.equal(body.includes(alice.username), false);
  });

  it("uses the sender's public image and a still poster for video avatars", async () => {
    const media = await database.Media.create({
      guid: generateGuid("media"),
      createdBy: alice.id,
      mediaType: MediaType.USER_ICON,
      extension: "png",
      status: "active",
    });
    await database.User.update({ icon: media.id }, { where: { id: alice.id } });
    await send(alice, dm.id, "picture");
    const first = pushes()[0].payload;
    assert.equal(first.sender?.avatarUrl, `${first.instanceUrl}/api/v1/media/user_icon/${media.guid}`);
    requests = [];
    await media.update({ extension: "webm" });
    await send(alice, dm.id, "video picture");
    assert.equal(pushes()[0].payload.sender?.avatarUrl, `${first.sender?.avatarUrl}/poster`);
  });

  it("groups group chats by their conversation and uses server nicknames for sender identity", async () => {
    const third = await createTestUser("delivery-third@test.com");
    const group = await ChannelService.createPrivateChannel([alice.id, bob.id, third.id]);
    await database.Channel.update({ name: "Weekend" }, { where: { id: group.id } });
    await send(alice, group.id, "group message");
    assert.equal(pushes()[0].payload.conversationTitle, "Weekend");
    requests = [];
    const { serverId, channelId } = await makeServer();
    await database.ServerMember.update({ nickname: "Captain Alice" }, { where: { serverId, userId: alice.id } });
    await send(alice, channelId, `hey <@user:${bob.id}>`);
    assert.equal(pushes()[0].payload.sender?.name, "Captain Alice");
    assert.match(pushes()[0].payload.conversationTitle!, /^#.* · push server$/);
  });

  it("drops optional metadata before truncating a message to fit the encrypted push budget", () => {
    const input: IPushPayload = {
      v: 1,
      type: "message",
      instanceUrl: "https://chat.example.com",
      userId: bob.id,
      channelId: dm.id,
      title: "Alice",
      body: "Message text",
      sentAt: Date.now(),
      sender: { id: alice.id, name: "Alice", avatarUrl: "https://chat.example.com/" + "x".repeat(2600) },
      conversationTitle: "Friends",
    };
    const fitted = (PushService as any).fit(input) as IPushPayload;
    assert.ok(pushPayloadSize(fitted) <= PUSH_PAYLOAD_MAX_BYTES);
    assert.equal(fitted.sender?.avatarUrl, undefined);
    assert.equal(fitted.body, input.body);
    assert.equal(input.sender?.avatarUrl?.length, 2625, "does not mutate a shared sender object");
    const oversized = (PushService as any).fit({
      ...input,
      title: "🌙".repeat(120),
      body: "🌙".repeat(1000),
      sender: { ...input.sender, name: "🌙".repeat(120) },
      conversationTitle: "🌙".repeat(120),
    }) as IPushPayload;
    assert.ok(pushPayloadSize(oversized) <= PUSH_PAYLOAD_MAX_BYTES);
  });

  it("never pushes to the sender, someone active, someone who muted them, or a switched-off phone", async () => {
    await send(bob, dm.id, "from bob");
    assert.equal(pushes().length, 0, "the sender");

    const active = mock.method(SocketService, "getLastActiveAt", async () => new Map([[bob.id, Date.now()]]));
    await send(alice, dm.id, "while bob is at his desk");
    assert.equal(pushes().length, 0, "active on another client");
    active.mock.restore();

    await database.UserPeerSetting.create({ userId: bob.id, peerId: alice.id, isMuted: true });
    await send(alice, dm.id, "muted");
    assert.equal(pushes().length, 0, "muted the sender");
    await database.UserPeerSetting.destroy({ where: {} });

    await database.UserPushDevice.update({ enabled: false }, { where: {} });
    await send(alice, dm.id, "switched off");
    assert.equal(pushes().length, 0, "phone switched off");
  });

  it("holds pushes back during Do Not Disturb even with the legacy override enabled", async () => {
    await database.User.update({ chosenStatus: "dnd" }, { where: { id: bob.id } });
    await send(alice, dm.id, "busy?");
    assert.equal(pushes().length, 0);
    await setPreferences({ pushDuringDnd: true });
    await send(alice, dm.id, "busy now?");
    assert.equal(pushes().length, 0);
    await database.User.update({ chosenStatus: "busy" }, { where: { id: bob.id } });
    await send(alice, dm.id, "busy still permits messages");
    assert.equal(pushes().length, 1);
  });

  it("pushes server mentions by default, and other server messages only when asked", async () => {
    const { serverId, channelId } = await makeServer();
    await send(alice, channelId, "nobody in particular");
    assert.equal(pushes().length, 0);

    await send(alice, channelId, `hey <@user:${bob.id}>`);
    const [{ payload }] = pushes();
    assert.equal(payload.type, "mention");
    assert.equal(payload.serverId, serverId);
    assert.equal(payload.body, `hey @${bob.username}`);
    assert.match(payload.title, new RegExp(`^${alice.username} in #`));

    requests = [];
    await setPreferences({ pushServerMessages: "all" });
    await send(alice, channelId, "everyone gets this now");
    assert.equal(pushes()[0]?.payload.type, "message");

    requests = [];
    await setPreferences({ pushServerMessages: "mentions" });
    await send(alice, channelId, "this should be quiet again");
    assert.equal(pushes().length, 0, "changing back to mentions uses the latest saved preference");
    await send(alice, channelId, `still mention <@user:${bob.id}>`);
    assert.equal(pushes()[0]?.payload.type, "mention");

    requests = [];
    const { res } = await apiFetch(baseUrl, `/notifications/server/${serverId}`, {
      method: "PATCH",
      token: bob.token,
      body: { muted: true },
    });
    assert.equal(res.status, 200);
    await send(alice, channelId, `muted server <@user:${bob.id}>`);
    assert.equal(pushes().length, 0, "a muted server holds even mentions back");
  });

  it("shows only what the lock-screen preview allows", async () => {
    await setPreferences({ pushPreview: "none" });
    await send(alice, dm.id, "the secret plan");
    const [{ payload }] = pushes();
    assert.equal(payload.title, "New message");
    assert.equal(payload.preview, "none");
    assert.equal(payload.body.includes("secret"), false);
    assert.equal(payload.sender, undefined);
    assert.equal(payload.conversationTitle, undefined);
    requests = [];
    const { channelId } = await makeServer();
    await send(alice, channelId, `hidden <@user:${bob.id}>`);
    assert.equal(pushes()[0].payload.sender, undefined);
    assert.equal(pushes()[0].payload.conversationTitle, undefined);
    requests = [];
    await setPreferences({ pushPreview: "sender" });
    await send(alice, dm.id, "hidden message text");
    assert.deepEqual(pushes()[0].payload.sender, { id: alice.id, name: alice.username });
    assert.equal(pushes()[0].payload.body, "Sent you a message");
  });

  it("pushes authorless welcome events as server notices", async () => {
    const created = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: alice.token,
      body: { name: "welcome server" },
    });
    const serverId = created.json.server.id;
    const channelId = created.json.channels.text.id;
    const configured = await apiFetch(baseUrl, `/server/${serverId}`, {
      method: "PATCH",
      token: alice.token,
      body: { welcomeChannelId: channelId },
    });
    assert.equal(configured.res.status, 200);
    await ServerMemberService.addMember(serverId, bob.id);
    await PushService.idle();
    const [{ payload }] = pushes();
    assert.equal(pushes().length, 1);
    assert.equal(payload.type, "mention");
    assert.equal(payload.serverId, serverId);
    assert.equal(payload.channelId, channelId);
    assert.match(payload.title, /^welcome server in #/);
    assert.equal(payload.body, `Welcome @${bob.username} to the server!`);
    assert.equal(payload.sender, undefined, "a system event does not impersonate a person");
  });

  it("forgets devices the provider says are gone", async () => {
    respond = (request) =>
      request.pushes.map((push) => ({
        deviceId: push.deviceId,
        platform: push.platform,
        status: "failed",
        error: { code: "Unregistered", retryable: false, tokenInvalid: true },
      }));
    await send(alice, dm.id, "hello?");
    assert.equal(await database.UserPushDevice.count(), 0);
  });

  it("drops pushes while the relay asks to slow down", async () => {
    mock.method(PushRelayService, "push", async (request: IPushRelayRequest) => {
      requests.push(request);
      throw new PushRelayError("rate_limited", 429, false, 30);
    });
    await send(alice, dm.id, "one");
    assert.equal(requests.length, 1);
    assert.ok(await storage.client.get("push:relay_backoff"));
    await send(alice, dm.id, "two");
    assert.equal(requests.length, 1, "nothing more is sent during the pause");
  });

  it("rings a phone for a call while it is still ringing", async () => {
    const { res } = await apiFetch(baseUrl, `/livekit/token/${dm.id}`, { token: alice.token });
    assert.equal(res.status, 200);
    await PushService.idle();
    const [{ payload }] = pushes();
    assert.equal(payload.type, "incoming_call");
    assert.equal(payload.title, alice.username);
    assert.equal(payload.channelId, dm.id);

    requests = [];
    await storage.channelLive.addUserToChannel(dm.id, (await database.Channel.findByPk(dm.id)).guid, {
      id: bob.id,
      guid: "bob-guid",
      username: bob.username,
      isMuted: false,
      isDeaf: false,
      streams: [],
    });
    await PushService.process({ kind: "call", channelId: dm.id, callerId: alice.id, startedAt: Date.now() });
    assert.equal(pushes().length, 0, "answered already");
  });

  it("saves ring-all-devices and rings every enabled phone while desktop messages remain suppressed", async () => {
    mock.method(SocketService, "getLastActiveAt", async () => new Map([[bob.id, Date.now()]]));
    const secondDevice = "cccccccccccccccccccccccccccccccc";
    const registration = await apiFetch(baseUrl, "/notifications/devices", {
      method: "POST",
      token: bob.token,
      body: {
        deviceId: secondDevice,
        platform: "ios",
        applicationId: "chat.refract.app",
        token: "bob-second-phone-token",
        encryptionKey: KEY,
      },
    });
    assert.equal(registration.res.status, 200);
    const call = () =>
      PushService.process({ kind: "call", channelId: dm.id, callerId: alice.id, startedAt: Date.now() });
    await call();
    assert.equal(pushes().length, 0, "active desktop keeps default calls quiet");
    await setPreferences({ pushRingAllDevices: true });
    await call();
    assert.deepEqual(new Set(pushes().map(({ push }) => push.deviceId)), new Set([DEVICE_ID, secondDevice]));
    assert.ok(pushes().every(({ payload }) => payload.type === "incoming_call"));
    requests = [];
    await send(alice, dm.id, "desktop still handles messages");
    assert.equal(pushes().length, 0);
    await setPreferences({ pushRingAllDevices: false });
    await call();
    assert.equal(pushes().length, 0, "turning the option off takes effect immediately");
    const invalid = await apiFetch(baseUrl, "/user/preferences", {
      method: "PATCH",
      token: bob.token,
      body: { preferences: { pushRingAllDevices: "true" } },
    });
    assert.equal(invalid.res.status, 400);
  });

  describe("events", () => {
    let serverId: number;
    let channelId: number;
    const invite = async (changes: Record<string, unknown> = {}) => {
      const start = Date.now() + 3600_000;
      const { res, json } = await apiFetch(baseUrl, `/calendar/servers/${serverId}/events`, {
        method: "POST",
        token: alice.token,
        body: {
          name: "Quiz night",
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(start + 3600_000).toISOString(),
          channelId,
          attendeeIds: [bob.id],
          ...changes,
        },
      });
      assert.equal(res.status, 200, JSON.stringify(json));
      await PushService.idle();
      return json.event as { id: number; startsAt: string };
    };
    const answer = async (eventId: number, status: string) => {
      const invitation = await database.CalendarInvitation.findOne({ where: { eventId, userId: bob.id } });
      const { res } = await apiFetch(baseUrl, `/calendar/invitations/${invitation.id}/respond`, {
        method: "POST",
        token: bob.token,
        body: { status },
      });
      assert.equal(res.status, 200);
    };
    const sweep = async (at: number) => {
      await CalendarService.sweep(at);
      await PushService.idle();
    };

    beforeEach(async () => {
      ({ serverId, channelId } = await makeServer());
      await database.Server.update({ config: JSON.stringify({ calendarsEnabled: true }) }, { where: { id: serverId } });
    });

    it("pushes an invitation the phone can answer, worded as the lock-screen preview allows", async () => {
      const event = await invite();
      const invitation = await database.CalendarInvitation.findOne({ where: { eventId: event.id } });
      assert.equal(pushes().length, 1);
      assert.deepEqual(pushes()[0].payload, {
        v: 1,
        type: "event_invitation",
        instanceUrl: pushes()[0].payload.instanceUrl,
        userId: bob.id,
        serverId,
        eventId: event.id,
        invitationId: invitation.id,
        // the phone writes the day and time in its own timezone
        startsAt: event.startsAt,
        allDay: false,
        title: "Event invitation · push server",
        body: `${alice.username} invited you to Quiz night`,
        preview: "full",
        sentAt: pushes()[0].payload.sentAt,
      });
      assert.equal(JSON.stringify(requests).includes("Quiz night"), false, "the relay sees ciphertext only");

      requests.length = 0;
      await setPreferences({ pushPreview: "sender" });
      await invite({ name: "Second" });
      assert.equal(pushes()[0].payload.body, `${alice.username} invited you to an event`);
      assert.equal(pushes()[0].payload.startsAt, undefined);

      requests.length = 0;
      await setPreferences({ pushPreview: "none" });
      await invite({ name: "Third" });
      assert.deepEqual(
        [pushes()[0].payload.title, pushes()[0].payload.body, pushes()[0].payload.startsAt],
        ["Event invitation", "Open Refract to see it.", undefined],
      );
      // it still leads to the event, and can still be answered
      assert.ok(pushes()[0].payload.eventId && pushes()[0].payload.invitationId);
    });

    it("never pushes an invitation the person's own settings hold back", async () => {
      const quiet: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
        [
          "events switched off",
          () => setPreferences({ pushEvents: false }),
          () => setPreferences({ pushEvents: true }),
        ],
        [
          "pushes switched off",
          () => setPreferences({ pushEnabled: false }),
          () => setPreferences({ pushEnabled: true }),
        ],
        [
          "Do Not Disturb",
          () => database.User.update({ chosenStatus: "dnd" }, { where: { id: bob.id } }),
          () => database.User.update({ chosenStatus: "online" }, { where: { id: bob.id } }),
        ],
        [
          "a muted server",
          () => NotificationSettingService.updateServer(bob.id, serverId, { muted: true }),
          () => NotificationSettingService.updateServer(bob.id, serverId, { muted: false }),
        ],
        [
          "a channel set to nothing",
          () => NotificationSettingService.updateChannel(bob.id, channelId, { level: "nothing" }),
          () => NotificationSettingService.updateChannel(bob.id, channelId, { level: "all" }),
        ],
        [
          "a muted inviter",
          () => database.UserPeerSetting.create({ userId: bob.id, peerId: alice.id, isMuted: true }),
          () => database.UserPeerSetting.destroy({ where: {} }),
        ],
      ];
      for (const [label, apply, lift] of quiet) {
        await apply();
        await invite();
        assert.equal(pushes().length, 0, label);
        await lift();
      }
      const active = mock.method(SocketService, "getLastActiveAt", async () => new Map([[bob.id, Date.now()]]));
      await invite();
      assert.equal(pushes().length, 0, "active on another client");
      active.mock.restore();
      // the event's own creator is never told about it, and an invitation already opened elsewhere is old news
      await invite({ attendeeIds: [alice.id] });
      assert.equal(pushes().length, 0, "the creator");
      await invite();
      assert.equal(pushes().length, 1);
    });

    it("pushes a reminder only for an invitation that was accepted, with snooze while there is time for one", async () => {
      const event = await invite();
      requests.length = 0;
      const start = Date.parse(event.startsAt);
      await sweep(start - 15 * 60_000);
      assert.equal(pushes().length, 0, "not answered");
      await answer(event.id, "tentative");
      await sweep(start - 15 * 60_000);
      assert.equal(pushes().length, 0, "tentative");

      await answer(event.id, "accepted");
      await sweep(start - 15 * 60_000);
      const reminder = await database.CalendarReminder.findOne({ where: { eventId: event.id, userId: bob.id } });
      assert.equal(pushes().length, 1);
      const { payload } = pushes()[0];
      assert.deepEqual(
        [payload.type, payload.userId, payload.serverId, payload.eventId, payload.reminderId, payload.canSnooze],
        ["event_reminder", bob.id, serverId, event.id, reminder.id, true],
      );
      assert.equal(payload.title, "Event reminder · push server");
      assert.match(payload.body, /^Quiz night starts in \d+ minutes$/);
      // delivered once: the sweep has claimed it
      await sweep(start - 15 * 60_000);
      assert.equal(pushes().length, 1);

      // snoozed, it comes again five minutes before, with nothing left to snooze to
      await CalendarService.actOnReminder(bob.id, reminder.id, true, start - 15 * 60_000);
      await sweep(start - 5 * 60_000);
      assert.equal(pushes().length, 2);
      assert.equal(pushes()[1].payload.canSnooze, false);
    });

    it("holds a reminder's push back with the reminder itself, and for the phone's own settings", async () => {
      const event = await invite();
      await answer(event.id, "accepted");
      const due = Date.parse(event.startsAt) - 15 * 60_000;
      requests.length = 0;

      await database.User.update({ chosenStatus: "dnd" }, { where: { id: bob.id } });
      await sweep(due);
      assert.equal(pushes().length, 0, "Do Not Disturb");
      await database.User.update({ chosenStatus: "online" }, { where: { id: bob.id } });
      await NotificationSettingService.updateServer(bob.id, serverId, { muted: true });
      await sweep(due);
      assert.equal(pushes().length, 0, "a muted server");
      await NotificationSettingService.updateServer(bob.id, serverId, { muted: false });
      await database.UserPeerSetting.create({ userId: bob.id, peerId: alice.id, isMuted: true });
      await sweep(due);
      assert.equal(pushes().length, 0, "a muted creator");
      await database.UserPeerSetting.destroy({ where: {} });

      // nothing was used up while it was held back
      await setPreferences({ pushEvents: false });
      await sweep(due);
      assert.equal(pushes().length, 0, "events switched off for the phone");
      // that one was delivered to their other clients, so it is not sent again
      await setPreferences({ pushEvents: true });
      await sweep(due);
      assert.equal(pushes().length, 0);
    });
  });

  it("does nothing while the instance has no relay credential", async () => {
    mock.method(PushRelayService, "isConfigured", async () => false);
    await send(alice, dm.id, "anyone?");
    assert.equal(requests.length, 0);
  });
});
