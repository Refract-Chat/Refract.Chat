import { describe, it, before, after, beforeEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { createTestServer, createTestUser, apiFetch, joinServer } from "../helpers";
import database from "../../models";
import CalendarService from "../../src/services/calendar";
import SocketService from "../../src/services/socket";
import MediaService from "../../src/services/media";
import NotificationSettingService from "../../src/services/notificationSetting";
import { SocketEventType, MediaType } from "@refract-chat/sdk";

type TestUser = { id: number; guid: string; username: string; token: string };
let httpServer: http.Server, baseUrl: string;
let owner: TestUser, alice: TestUser, outsider: TestUser;
let serverId: number, channelId: number;
const call = (user: TestUser, path: string, method = "GET", body?: any) =>
  apiFetch(baseUrl, path, { token: user.token, method, body });
const path = (suffix = "events") => `/calendar/servers/${serverId}/${suffix}`;
const details = (extra: any = {}) => ({
  name: "Game night",
  startsAt: new Date(Date.now() + 3600_000).toISOString(),
  endsAt: new Date(Date.now() + 7200_000).toISOString(),
  ...(extra.attendeeIds ? { channelId } : {}),
  ...extra,
});
const create = async (body = details()) => {
  const { res, json } = await call(owner, path(), "POST", body);
  assert.equal(res.status, 200, JSON.stringify(json));
  return json.event;
};
/** Answer an invitation: only someone who accepts is reminded. */
const answer = async (user: TestUser, eventId: number, status = "accepted") => {
  const invitation = await database.CalendarInvitation.findOne({ where: { eventId, userId: user.id } });
  const { res, json } = await call(user, `/calendar/invitations/${invitation.id}/respond`, "POST", { status });
  assert.equal(res.status, 200, JSON.stringify(json));
};

describe("server calendar", () => {
  before(async () => ({ httpServer, baseUrl } = await createTestServer()));
  after(() => httpServer.close());
  beforeEach(async () => {
    owner = await createTestUser("calendar-owner@test.com");
    alice = await createTestUser("calendar-alice@test.com");
    outsider = await createTestUser("calendar-outsider@test.com");
    const { json } = await call(owner, "/server", "POST", { name: "Calendar server" });
    serverId = json.server.id;
    channelId = json.channels.text.id;
    await joinServer(baseUrl, serverId, owner.token, alice.token);
    const { res } = await call(owner, `/server/${serverId}`, "PATCH", { calendarsEnabled: true });
    assert.equal(res.status, 200);
  });

  it("has one server-scoped calendar, defaults off and preserves unrelated server config", async () => {
    const { json: second } = await call(owner, "/server", "POST", { name: "Second server" });
    assert.equal((await call(owner, `/calendar/servers/${second.server.id}/unread`)).res.status, 404);
    const { res, json } = await call(owner, `/server/${serverId}`, "PATCH", {
      calendarsEnabled: false,
      welcomeChannelId: channelId,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(json.server.config).welcomeChannelId, channelId);
    assert.equal((await call(owner, path(), "POST", details())).res.status, 404);
    assert.equal((await call(alice, `/server/${serverId}`, "PATCH", { calendarsEnabled: true })).res.status, 403);
    assert.equal((await call(owner, `/server/${serverId}`, "PATCH", { calendarsEnabled: "true" })).res.status, 400);
  });

  it("requires independent create, update and delete role permissions", async () => {
    assert.equal((await call(alice, path(), "POST", details())).res.status, 403);
    const event = await create();
    assert.equal((await call(alice, path(`events/${event.id}`), "PATCH", { name: "Changed" })).res.status, 403);
    assert.equal((await call(alice, path(`events/${event.id}`), "DELETE")).res.status, 403);
    const { json: roles } = await call(owner, `/role/${serverId}`);
    const member = roles.roles.find((role: any) => role.systemKey === "member");
    const grant = await call(owner, `/role/${serverId}/${member.id}`, "PATCH", {
      permissions: { create_events: true },
    });
    assert.equal(grant.res.status, 200, JSON.stringify(grant.json));
    assert.equal((await call(alice, path(), "POST", details())).res.status, 200);
    assert.equal((await call(alice, path(`events/${event.id}`), "PATCH", { name: "Changed" })).res.status, 403);
  });

  it("enforces required name, start and end, all-day boundaries and valid optional fields", async () => {
    for (const body of [
      details({ name: " " }),
      details({ startsAt: undefined }),
      details({ endsAt: undefined }),
      details({ endsAt: "bad" }),
      details({ endsAt: "2020-01-01T00:00:00.000Z" }),
      details({ startsAt: "2026-02-30T00:00:00.000Z" }),
      details({ allDay: true }),
      details({ location: "https://evil.example" }),
      details({ attendeeIds: [outsider.id] }),
      details({ attendeeIds: [alice.id, alice.id] }),
      details({ channelId: 999999 }),
      details({ banner: 999999 }),
    ]) {
      const { res, json } = await call(owner, path(), "POST", body);
      assert.equal(res.status, 400, JSON.stringify({ body, json }));
    }
    const allDay = await create(
      details({ allDay: true, startsAt: "2027-04-01T00:00:00.000Z", endsAt: "2027-04-02T00:00:00.000Z" }),
    );
    assert.equal(allDay.allDay, true);
    assert.equal(await database.CalendarEvent.count(), 1);
  });

  it("scopes reads and writes to membership and server, and redacts hidden linked channels", async () => {
    const event = await create(details({ attendeeIds: [alice.id] }));
    assert.equal((await call(outsider, path(`events/${event.id}`))).res.status, 403);
    const { json: other } = await call(owner, "/server", "POST", { name: "Other" });
    await call(owner, `/server/${other.server.id}`, "PATCH", { calendarsEnabled: true });
    assert.equal((await call(owner, `/calendar/servers/${other.server.id}/events/${event.id}`)).res.status, 404);
    assert.equal(
      (await call(owner, `/calendar/servers/${other.server.id}/events/${event.id}`, "PATCH", { name: "Escape" })).res
        .status,
      404,
    );
    const { json: secret } = await call(owner, `/channel/server/${serverId}`, "POST", {
      name: "secret",
      type: "SERVER_TEXT",
      isPrivate: true,
      accessRoleIds: [],
    });
    const linked = await create(details({ channelId: secret.channel.id }));
    const { json: read } = await call(alice, path(`events/${linked.id}`));
    assert.equal(read.event.channelId, null);
    assert.equal((await call(owner, path(`events/${linked.id}`))).json.event.channelId, secret.channel.id);
  });

  it("accepts only human attendees who can view a selected channel", async () => {
    for (const selected of [null, undefined]) {
      const { res } = await call(owner, path(), "POST", details({ channelId: selected, attendeeIds: [alice.id] }));
      assert.equal(res.status, 400);
    }
    const { json: secret } = await call(owner, `/channel/server/${serverId}`, "POST", {
      name: "restricted",
      type: "SERVER_TEXT",
      isPrivate: true,
      accessRoleIds: [],
    });
    assert.equal(
      (await call(owner, path(), "POST", details({ channelId: secret.channel.id, attendeeIds: [alice.id] }))).res
        .status,
      400,
    );
    const listed = await call(owner, `/channel/${channelId}/members`);
    assert.ok(listed.json.members.some((member: any) => member.id === alice.id));
    const event = await create(details({ channelId, attendeeIds: [alice.id] }));
    // Whoever creates an event attends it, accepted, without choosing themselves or a channel.
    assert.deepEqual(event.attendeeIds, [owner.id, alice.id]);
    assert.deepEqual(event.attendeeResponses, { [owner.id]: "accepted", [alice.id]: "pending" });
    assert.equal(await database.CalendarInvitation.count({ where: { eventId: event.id, userId: owner.id } }), 0);
    const start = Date.now() + 3600_000;
    const solo = await create(details({ startsAt: new Date(start).toISOString() }));
    assert.deepEqual(solo.attendeeIds, [owner.id]);
    assert.deepEqual(solo.attendeeResponses, { [owner.id]: "accepted" });
    const due = (await CalendarService.pendingReminders(owner.id, start - 15 * 60_000)).map((item) => item.event.id);
    assert.deepEqual(due.sort(), [event.id, solo.id].sort());
    // They can step out of an event that has a channel to choose from, and an edit does not put them back.
    const left = await call(owner, path(`events/${event.id}`), "PATCH", { attendeeIds: [alice.id] });
    assert.deepEqual(left.json.event.attendeeIds, [alice.id]);
    const renamed = await call(owner, path(`events/${solo.id}`), "PATCH", { name: "Solo", attendeeIds: [] });
    assert.deepEqual(renamed.json.event.attendeeIds, [owner.id]);
    await joinServer(baseUrl, serverId, owner.token, outsider.token);
    await database.User.update({ isBot: true }, { where: { id: outsider.id } });
    assert.equal(
      (await call(owner, path(), "POST", details({ channelId, attendeeIds: [outsider.id] }))).res.status,
      400,
    );
    assert.equal((await call(owner, path(), "POST", details({ channelId, attendeeIds: null }))).res.status, 400);
  });

  it("prunes ineligible attendees when a channel changes, and clears them when it is removed", async () => {
    const event = await create(details({ attendeeIds: [owner.id, alice.id] }));
    const { json: secret } = await call(owner, `/channel/server/${serverId}`, "POST", {
      name: "restricted",
      type: "SERVER_TEXT",
      isPrivate: true,
      accessRoleIds: [],
    });
    const explicit = await call(owner, path(`events/${event.id}`), "PATCH", {
      channelId: secret.channel.id,
      attendeeIds: [alice.id],
    });
    assert.equal(explicit.res.status, 400);
    assert.equal((await database.CalendarEvent.findByPk(event.id)).channelId, channelId);
    const pruned = await call(owner, path(`events/${event.id}`), "PATCH", { channelId: secret.channel.id });
    assert.equal(pruned.res.status, 200, JSON.stringify(pruned.json));
    assert.deepEqual(pruned.json.event.attendeeIds, [owner.id]);
    const cleared = await call(owner, path(`events/${event.id}`), "PATCH", { channelId: null });
    assert.equal(cleared.res.status, 200);
    // only the creator, who needs no channel, is left
    assert.deepEqual(cleared.json.event.attendeeIds, [owner.id]);
    assert.equal(await database.CalendarReminder.count({ where: { eventId: event.id } }), 1);
    assert.equal((await call(owner, path(`events/${event.id}`), "PATCH", { attendeeIds: [alice.id] })).res.status, 400);
  });

  it("preserves hidden channels and legacy attendees on unrelated edits", async () => {
    const { json: roles } = await call(owner, `/role/${serverId}`);
    const member = roles.roles.find((role: any) => role.systemKey === "member");
    await call(owner, `/role/${serverId}/${member.id}`, "PATCH", { permissions: { update_events: true } });
    const { json: secret } = await call(owner, `/channel/server/${serverId}`, "POST", {
      name: "restricted",
      type: "SERVER_TEXT",
      isPrivate: true,
      accessRoleIds: [],
    });
    const event = await create(details({ channelId: secret.channel.id, attendeeIds: [owner.id] }));
    const changed = await call(alice, path(`events/${event.id}`), "PATCH", { name: "Renamed event" });
    assert.equal(changed.res.status, 200, JSON.stringify(changed.json));
    assert.equal(changed.json.event.channelId, null);
    assert.deepEqual(changed.json.event.attendeeIds, [owner.id]);
    assert.equal((await database.CalendarEvent.findByPk(event.id)).channelId, secret.channel.id);
    assert.equal((await call(alice, path(`events/${event.id}`), "PATCH", { attendeeIds: [owner.id] })).res.status, 400);
    await database.CalendarEvent.update({ channelId: null }, { where: { id: event.id } });
    const legacy = await call(owner, path(`events/${event.id}`), "PATCH", { name: "Legacy edit" });
    assert.equal(legacy.res.status, 200);
    assert.deepEqual(legacy.json.event.attendeeIds, [owner.id]);
  });

  it("rechecks current channel access before private reminders or snooze actions", async () => {
    const start = Date.now() + 3600_000;
    const event = await create(details({ startsAt: new Date(start).toISOString(), attendeeIds: [alice.id] }));
    await answer(alice, event.id);
    const due = start - 15 * 60_000;
    const [pending] = await CalendarService.pendingReminders(alice.id, due);
    assert.ok(pending);
    // Use the channel API to revoke access, including its normal permission-cache invalidation.
    const restricted = await call(owner, `/channel/server/${serverId}/${channelId}`, "PATCH", {
      isPrivate: true,
      accessRoleIds: [],
    });
    assert.equal(restricted.res.status, 200, JSON.stringify(restricted.json));
    assert.equal((await CalendarService.pendingReminders(alice.id, due)).length, 0);
    await assert.rejects(CalendarService.actOnReminder(alice.id, pending.id, true, due));
    await CalendarService.sweep(due);
    assert.equal(
      (await database.CalendarReminder.findOne({ where: { eventId: event.id, userId: alice.id } })).notifiedAt,
      null,
    );
    const edited = await call(owner, path(`events/${event.id}`), "PATCH", { name: "Access changed" });
    assert.equal(edited.res.status, 200);
    assert.deepEqual(edited.json.event.attendeeIds, [owner.id, alice.id]);
    assert.equal((await call(owner, path(`events/${event.id}`), "PATCH", { attendeeIds: [alice.id] })).res.status, 400);
  });

  it("lists overlapping events in a bounded range and only clears an individually opened event", async () => {
    const first = await create(),
      second = await create();
    const { json: unread } = await call(alice, path("unread"));
    assert.deepEqual(unread.eventIds.sort(), [first.id, second.id].sort());
    const from = new Date(Date.now()).toISOString(),
      to = new Date(Date.now() + 86400_000).toISOString();
    assert.equal(
      (await call(alice, path(`events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`))).json.events
        .length,
      2,
    );
    assert.equal((await call(alice, path("unread"))).json.count, 2);
    const opened = await call(alice, path("seen"), "POST", { eventId: first.id });
    assert.deepEqual(opened.json.eventIds, [second.id]);
    await call(alice, path("seen"), "POST", { eventId: first.id });
    assert.equal(await database.CalendarRead.count(), 1);
    assert.equal((await call(owner, path("unread"))).json.count, 2);
    assert.equal((await call(alice, path("events?from=bad&to=bad"))).res.status, 400);
  });

  it("persists targeted reminders, claims once, snoozes to five minutes and enforces recipient ownership", async () => {
    const start = Date.now() + 3600_000;
    const event = await create(
      details({
        startsAt: new Date(start).toISOString(),
        endsAt: new Date(start + 3600_000).toISOString(),
        attendeeIds: [alice.id],
      }),
    );
    await answer(alice, event.id);
    assert.equal((await CalendarService.pendingReminders(alice.id, start - 16 * 60_000)).length, 0);
    const pending = await CalendarService.pendingReminders(alice.id, start - 15 * 60_000);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].event.id, event.id);
    assert.equal(pending[0].canSnooze, true);
    // the creator attends too, with a reminder of their own
    assert.equal((await CalendarService.pendingReminders(owner.id, start - 15 * 60_000)).length, 1);
    const original = SocketService.emitToUser;
    let reminders = 0;
    SocketService.emitToUser = async (...args: any[]) => {
      if (args[1] === SocketEventType.CALENDAR_REMINDER && args[0] === alice.id) reminders++;
    };
    try {
      await Promise.all([CalendarService.sweep(start - 15 * 60_000), CalendarService.sweep(start - 15 * 60_000)]);
      assert.equal(reminders, 1);
      await assert.rejects(CalendarService.actOnReminder(owner.id, pending[0].id, true, start - 15 * 60_000));
      await CalendarService.actOnReminder(alice.id, pending[0].id, true, start - 15 * 60_000);
      assert.equal((await CalendarService.pendingReminders(alice.id, start - 6 * 60_000)).length, 0);
      assert.equal((await CalendarService.pendingReminders(alice.id, start - 5 * 60_000))[0].stage, "snoozed");
      await CalendarService.sweep(start - 5 * 60_000);
      assert.equal(reminders, 2);
      await CalendarService.actOnReminder(alice.id, pending[0].id, false, start - 5 * 60_000);
      assert.equal((await CalendarService.pendingReminders(alice.id, start - 4 * 60_000)).length, 0);
    } finally {
      SocketService.emitToUser = original;
    }
  });

  it("applies custom times and opt-out at delivery and skips all-day or disabled calendars", async () => {
    const start = Date.now() + 3600_000;
    const timed = await create(details({ startsAt: new Date(start).toISOString(), attendeeIds: [alice.id] }));
    await answer(alice, timed.id);
    await database.User.update(
      { preferences: JSON.stringify({ calendarReminderMinutes: 30 }) },
      { where: { id: alice.id } },
    );
    assert.equal((await CalendarService.pendingReminders(alice.id, start - 30 * 60_000)).length, 1);
    await database.User.update(
      { preferences: JSON.stringify({ calendarRemindersEnabled: false }) },
      { where: { id: alice.id } },
    );
    assert.equal((await CalendarService.pendingReminders(alice.id, start - 15 * 60_000)).length, 0);
    await database.User.update({ preferences: "{}" }, { where: { id: alice.id } });
    await call(owner, `/server/${serverId}`, "PATCH", { calendarsEnabled: false });
    assert.equal((await CalendarService.pendingReminders(alice.id, start - 15 * 60_000)).length, 0);
    await call(owner, `/server/${serverId}`, "PATCH", { calendarsEnabled: true });
    const allDay = await create(
      details({
        allDay: true,
        startsAt: "2027-04-01T00:00:00.000Z",
        endsAt: "2027-04-02T00:00:00.000Z",
        attendeeIds: [alice.id],
      }),
    );
    await answer(alice, allDay.id);
    assert.equal((await CalendarService.pendingReminders(alice.id, Date.parse(allDay.startsAt) - 600_000)).length, 0);
    for (const preferences of [
      { calendarReminderMinutes: 0 },
      { calendarReminderMinutes: 1.5 },
      { calendarReminderMinutes: 10081 },
      { calendarRemindersEnabled: "no" },
    ]) {
      assert.equal((await call(alice, "/user/preferences", "PATCH", { preferences })).res.status, 400);
    }
  });

  it("reminds the creator and invitees who accepted, and nobody who has not said they are coming", async () => {
    const start = Date.now() + 3600_000;
    const due = start - 15 * 60_000;
    const event = await create(details({ startsAt: new Date(start).toISOString(), attendeeIds: [owner.id, alice.id] }));
    const pending = async (user: TestUser) => (await CalendarService.pendingReminders(user.id, due)).length;
    const row = () => database.CalendarReminder.findOne({ where: { eventId: event.id, userId: alice.id } });
    // the creator is taken to be going; an invitee is not until they say so
    assert.equal(await pending(owner), 1);
    assert.equal(await pending(alice), 0);
    const original = SocketService.emitToUser;
    const reminded: number[] = [];
    SocketService.emitToUser = async (...args: any[]) => {
      if (args[1] === SocketEventType.CALENDAR_REMINDER) reminded.push(args[0]);
    };
    try {
      await CalendarService.sweep(due);
      assert.deepEqual(reminded, [owner.id]);
      // an unanswered invitation does not use the reminder up
      assert.equal((await row()).notifiedAt, null);
      for (const status of ["tentative", "declined"]) {
        await answer(alice, event.id, status);
        assert.equal(await pending(alice), 0, status);
        await CalendarService.sweep(due);
      }
      assert.deepEqual(reminded, [owner.id]);
      await answer(alice, event.id, "accepted");
      assert.equal(await pending(alice), 1);
      await CalendarService.sweep(due);
      assert.deepEqual(reminded, [owner.id, alice.id]);
      assert.ok((await row()).notifiedAt);
      // changing their mind takes the prompt away, and accepting again starts afresh
      await answer(alice, event.id, "tentative");
      assert.equal(await pending(alice), 0);
      await assert.rejects(CalendarService.actOnReminder(alice.id, (await row()).id, false, due));
      await answer(alice, event.id, "accepted");
      assert.equal((await row()).notifiedAt, null);
      await CalendarService.sweep(due);
      assert.deepEqual(reminded, [owner.id, alice.id, alice.id]);
    } finally {
      SocketService.emitToUser = original;
    }
  });

  it("holds reminders back for Do Not Disturb, the server's and channel's notification settings and muted or blocked people, until those end", async () => {
    const start = Date.now() + 3600_000;
    const due = start - 15 * 60_000;
    const event = await create(details({ startsAt: new Date(start).toISOString(), attendeeIds: [alice.id] }));
    await answer(alice, event.id);
    const pending = async () => (await CalendarService.pendingReminders(alice.id, due)).length;
    const row = () => database.CalendarReminder.findOne({ where: { eventId: event.id, userId: alice.id } });
    assert.equal(await pending(), 1);
    const original = SocketService.emitToUser;
    let reminders = 0;
    SocketService.emitToUser = async (...args: any[]) => {
      if (args[1] === SocketEventType.CALENDAR_REMINDER && args[0] === alice.id) reminders++;
    };
    try {
      const held = async (label: string, apply: () => Promise<unknown>, lift: () => Promise<unknown>) => {
        await apply();
        assert.equal(await pending(), 0, label);
        await CalendarService.sweep(due);
        assert.equal(reminders, 0, label);
        // not used up while held back, so it can still be delivered afterwards
        assert.equal((await row()).notifiedAt, null, label);
        await lift();
        assert.equal(await pending(), 1, `${label}, lifted`);
      };
      await held(
        "Do Not Disturb",
        () => database.User.update({ chosenStatus: "dnd" }, { where: { id: alice.id } }),
        () => database.User.update({ chosenStatus: "online" }, { where: { id: alice.id } }),
      );
      await held(
        "a muted server",
        () => NotificationSettingService.updateServer(alice.id, serverId, { muted: true }),
        () => NotificationSettingService.updateServer(alice.id, serverId, { muted: false }),
      );
      await held(
        "a server set to nothing",
        () => NotificationSettingService.updateServer(alice.id, serverId, { level: "nothing" }),
        () => NotificationSettingService.updateServer(alice.id, serverId, { level: "all" }),
      );
      await held(
        "a muted channel",
        () => NotificationSettingService.updateChannel(alice.id, channelId, { muted: true }),
        () => NotificationSettingService.updateChannel(alice.id, channelId, { muted: false }),
      );
      await held(
        "a channel set to nothing",
        () => NotificationSettingService.updateChannel(alice.id, channelId, { level: "nothing" }),
        () => NotificationSettingService.updateChannel(alice.id, channelId, { level: "all" }),
      );
      await held(
        "a muted creator",
        () => database.UserPeerSetting.create({ userId: alice.id, peerId: owner.id, isMuted: true }),
        () => database.UserPeerSetting.destroy({ where: {} }),
      );
      await held(
        "a blocked creator",
        () => database.Friendship.create({ initiatorId: alice.id, recipientId: owner.id, status: "BLOCKED" }),
        () => database.Friendship.destroy({ where: {} }),
      );
      // a reminder is addressed to them by name, so "only mentions" lets it through
      await NotificationSettingService.updateServer(alice.id, serverId, { level: "mentions" });
      assert.equal(await pending(), 1);
      await CalendarService.sweep(due);
      assert.equal(reminders, 1);
    } finally {
      SocketService.emitToUser = original;
    }
  });

  it("refuses changes to an event under way or over, which can still be answered and deleted", async () => {
    const event = await create(details({ attendeeIds: [alice.id] }));
    const patch = (id: number, body: any) => call(owner, path(`events/${id}`), "PATCH", body);
    assert.equal((await patch(event.id, { name: "Still to come" })).res.status, 200);

    // under way: started a minute ago, an hour left
    await database.CalendarEvent.update({ startsAt: new Date(Date.now() - 60_000) }, { where: { id: event.id } });
    const refused = await patch(event.id, { name: "Too late" });
    assert.equal(refused.res.status, 409, JSON.stringify(refused.json));
    assert.match(JSON.stringify(refused.json), /only be deleted/);
    // moving it back into the future is a change like any other
    const later = new Date(Date.now() + 3600_000).toISOString();
    assert.equal((await patch(event.id, { startsAt: later })).res.status, 409);
    assert.equal((await patch(event.id, { attendeeIds: [] })).res.status, 409);
    const stored = await database.CalendarEvent.findByPk(event.id);
    assert.equal(stored.name, "Still to come");
    assert.ok(new Date(stored.startsAt).getTime() < Date.now());
    assert.equal(await database.CalendarInvitation.count({ where: { eventId: event.id } }), 1);
    // an invitee may still change their answer
    await answer(alice, event.id, "declined");
    assert.equal((await call(owner, path(`events/${event.id}`))).json.event.attendeeResponses[alice.id], "declined");

    // over
    await database.CalendarEvent.update(
      { startsAt: new Date(Date.now() - 7200_000), endsAt: new Date(Date.now() - 3600_000) },
      { where: { id: event.id } },
    );
    assert.equal((await patch(event.id, { description: "Rewritten history" })).res.status, 409);
    assert.equal((await call(owner, path(`events/${event.id}`), "DELETE")).res.status, 200);
    assert.equal(await database.CalendarEvent.count({ where: { id: event.id } }), 0);

    // all-day events are dates: yesterday's has begun everywhere, tomorrow's nowhere
    const today = Math.floor(Date.now() / 86400_000) * 86400_000;
    const allDay = (start: number) =>
      create(
        details({
          allDay: true,
          startsAt: new Date(start).toISOString(),
          endsAt: new Date(start + 86400_000).toISOString(),
        }),
      );
    const yesterday = await allDay(today - 86400_000);
    const tomorrow = await allDay(today + 86400_000);
    assert.equal((await patch(yesterday.id, { name: "Yesterday" })).res.status, 409);
    assert.equal((await patch(tomorrow.id, { name: "Tomorrow" })).res.status, 200);
    assert.equal((await call(owner, path(`events/${yesterday.id}`), "DELETE")).res.status, 200);
  });

  it("resets changed event schedules, removes attendees and cleans reads/reminders on leave and delete", async () => {
    const event = await create(details({ attendeeIds: [alice.id] }));
    const row = await database.CalendarReminder.findOne({ where: { eventId: event.id, userId: alice.id } });
    await row.update({ dismissedAt: new Date() });
    await call(owner, path(`events/${event.id}`), "PATCH", { startsAt: new Date(Date.now() + 4000_000).toISOString() });
    assert.equal((await row.reload()).dismissedAt, null);
    await call(alice, path("seen"), "POST", { eventId: event.id });
    await call(alice, `/server/${serverId}/leave`, "DELETE");
    assert.equal(await database.CalendarReminder.count({ where: { userId: alice.id } }), 0);
    assert.equal(await database.CalendarRead.count(), 0);
    await call(owner, path(`events/${event.id}`), "DELETE");
    assert.equal(await database.CalendarEvent.count(), 0);
    await create(details({ attendeeIds: [owner.id] }));
    await call(owner, `/server/${serverId}`, "DELETE");
    assert.equal(await database.CalendarEvent.count(), 0);
    assert.equal(await database.CalendarReminder.count(), 0);
  });

  it("links only owned banner uploads and keeps shared banner files alive until their final reference is removed", async () => {
    const banner = await database.Media.create({
      guid: "calendar-banner",
      createdBy: owner.id,
      mediaType: MediaType.SERVER_BANNER,
      fileName: "banner.png",
      extension: "png",
      mediaSize: 1,
      storageUrl: "unused",
    });
    const wrongOwner = await database.Media.create({
      guid: "calendar-other-banner",
      createdBy: alice.id,
      mediaType: MediaType.SERVER_BANNER,
      fileName: "banner.png",
      extension: "png",
      mediaSize: 1,
      storageUrl: "unused",
    });
    const wrongType = await database.Media.create({
      guid: "calendar-attachment",
      createdBy: owner.id,
      mediaType: MediaType.MESSAGE_ATTACHMENT,
      fileName: "text.txt",
      extension: "txt",
      mediaSize: 1,
      storageUrl: "unused",
    });
    assert.equal((await call(owner, path(), "POST", details({ banner: wrongOwner.id }))).res.status, 400);
    assert.equal((await call(owner, path(), "POST", details({ banner: wrongType.id }))).res.status, 400);
    const first = await create(details({ banner: banner.id }));
    const second = await create(details({ banner: banner.id }));
    assert.equal((await banner.reload()).status, "linked");
    await MediaService.markMedia([banner.id], "removed");
    assert.equal((await banner.reload()).status, "linked");
    await call(owner, path(`events/${first.id}`), "DELETE");
    assert.equal((await banner.reload()).status, "linked");
    await call(owner, path(`events/${second.id}`), "PATCH", { banner: null });
    assert.equal((await banner.reload()).status, "removed");
    assert.equal((await call(owner, path(), "POST", details({ banner: banner.id }))).res.status, 400);
  });
});
