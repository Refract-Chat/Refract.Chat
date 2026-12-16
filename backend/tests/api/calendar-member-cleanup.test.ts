import { after, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { SocketEventType, type ICalendarEvent } from "@refract-chat/sdk";
import { apiFetch, createTestServer, createTestUser, joinServer } from "../helpers";
import database from "../../models";
import CalendarService from "../../src/services/calendar";
import ServerMemberService from "../../src/services/serverMember";
import SocketService from "../../src/services/socket";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;
type Calendar = { serverId: number; channelId: number };
let httpServer: http.Server, baseUrl: string;
let owner: TestUser, alice: TestUser, bob: TestUser;
let calendar: Calendar;
const call = (user: TestUser, path: string, method = "GET", body?: any) =>
  apiFetch(baseUrl, path, { token: user.token, method, body });
const eventPath = (scope: Calendar, eventId?: number) =>
  `/calendar/servers/${scope.serverId}/events${eventId ? `/${eventId}` : ""}`;

async function makeCalendar(): Promise<Calendar> {
  const result = await call(owner, "/server", "POST", { name: "Member cleanup" });
  assert.equal(result.res.status, 200, JSON.stringify(result.json));
  const scope = { serverId: result.json.server.id, channelId: result.json.channels.text.id };
  for (const user of [alice, bob]) {
    const invited = await joinServer(baseUrl, scope.serverId, owner.token, user.token);
    assert.equal(invited.res.status, 200, JSON.stringify(invited.json));
  }
  await call(owner, `/server/${scope.serverId}`, "PATCH", { calendarsEnabled: true });
  return scope;
}

async function createEvent(
  scope = calendar,
  allDay = false,
  attendeeIds = [alice.id, bob.id],
): Promise<ICalendarEvent> {
  const start = allDay
    ? new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z").getTime() + 86400_000
    : Date.now() + 3600_000;
  const result = await call(owner, eventPath(scope), "POST", {
    name: allDay ? "All-day gathering" : "Timed gathering",
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(start + (allDay ? 86400_000 : 3600_000)).toISOString(),
    allDay,
    channelId: scope.channelId,
    attendeeIds,
  });
  assert.equal(result.res.status, 200, JSON.stringify(result.json));
  return result.json.event;
}

async function assertRemoved(event: ICalendarEvent, userId = alice.id) {
  assert.ok(await database.CalendarEvent.findByPk(event.id), "removing an attendee preserves the event");
  assert.equal(await database.CalendarReminder.count({ where: { eventId: event.id, userId } }), 0);
  assert.equal(await database.CalendarInvitation.count({ where: { eventId: event.id, userId } }), 0);
  assert.equal(await database.CalendarRead.count({ where: { eventId: event.id, userId } }), 0);
  const detail = await call(owner, eventPath({ serverId: event.serverId, channelId: event.channelId! }, event.id));
  assert.equal(detail.res.status, 200, JSON.stringify(detail.json));
  assert.ok(!detail.json.event.attendeeIds.includes(userId));
  assert.equal(detail.json.event.attendeeResponses[userId], undefined);
}

describe("calendar member removal cleanup", () => {
  before(async () => ({ httpServer, baseUrl } = await createTestServer()));
  after(() => httpServer.close());
  beforeEach(async () => {
    owner = await createTestUser("cleanup-owner@test.com");
    alice = await createTestUser("cleanup-alice@test.com");
    bob = await createTestUser("cleanup-bob@test.com");
    calendar = await makeCalendar();
  });

  for (const action of ["leave", "kick", "ban"] as const) {
    it(`${action} removes every RSVP and read state from timed and all-day events, preserving other members and servers`, async () => {
      const events: ICalendarEvent[] = [];
      for (const [index, status] of ["pending", "accepted", "tentative", "declined"].entries()) {
        const event = await createEvent(calendar, index % 2 === 1);
        events.push(event);
        const invitation = await database.CalendarInvitation.findOne({
          where: { eventId: event.id, userId: alice.id },
        });
        if (status !== "pending") {
          const response = await call(alice, `/calendar/invitations/${invitation.id}/respond`, "POST", { status });
          assert.equal(response.res.status, 200, JSON.stringify(response.json));
        }
        await CalendarService.markSeen(calendar.serverId, alice.id, event.id);
        await CalendarService.markSeen(calendar.serverId, bob.id, event.id);
      }
      const otherCalendar = await makeCalendar();
      const otherEvent = await createEvent(otherCalendar);
      await CalendarService.markSeen(otherCalendar.serverId, alice.id, otherEvent.id);
      const publicEvents: any[] = [];
      const privateEvents: Array<{ userId: number; type: string; payload: any }> = [];
      const emitToServer = SocketService.emitToServer;
      const emitToUser = SocketService.emitToUser;
      SocketService.emitToServer = async (serverId, type, payload) => {
        if (type === SocketEventType.CALENDAR_UPDATED) publicEvents.push({ serverId, ...payload });
      };
      SocketService.emitToUser = async (userId, type, payload) => {
        privateEvents.push({ userId, type, payload });
      };
      try {
        const removed =
          action === "leave"
            ? await call(alice, `/server/${calendar.serverId}/leave`, "DELETE")
            : action === "kick"
              ? await call(owner, `/server/${calendar.serverId}/members/${alice.guid}`, "DELETE")
              : await call(owner, `/moderation/servers/${calendar.serverId}/bans/${alice.guid}`, "POST", {});
        assert.equal(removed.res.status, 200, JSON.stringify(removed.json));
      } finally {
        SocketService.emitToServer = emitToServer;
        SocketService.emitToUser = emitToUser;
      }
      assert.equal(await database.ServerMember.count({ where: { serverId: calendar.serverId, userId: alice.id } }), 0);
      for (const event of events) {
        await assertRemoved(event);
        assert.equal(await database.CalendarReminder.count({ where: { eventId: event.id, userId: bob.id } }), 1);
        assert.equal(await database.CalendarInvitation.count({ where: { eventId: event.id, userId: bob.id } }), 1);
        assert.equal(await database.CalendarRead.count({ where: { eventId: event.id, userId: bob.id } }), 1);
      }
      for (const model of [database.CalendarReminder, database.CalendarInvitation, database.CalendarRead]) {
        assert.equal(await model.count({ where: { eventId: otherEvent.id, userId: alice.id } }), 1);
      }
      assert.deepEqual(
        publicEvents.map((entry) => entry.eventId).sort((a, b) => a - b),
        events.map((event) => event.id).sort((a, b) => a - b),
      );
      assert.ok(publicEvents.every((entry) => entry.serverId === calendar.serverId && entry.change === "updated"));
      for (const type of [
        SocketEventType.CALENDAR_INVITATIONS_UPDATED,
        SocketEventType.CALENDAR_REMINDERS_UPDATED,
        SocketEventType.CALENDAR_READ_UPDATED,
      ]) {
        assert.ok(privateEvents.some((entry) => entry.userId === alice.id && entry.type === type));
      }
      assert.ok(
        (await CalendarService.pendingReminders(alice.id, Date.parse(events[0].startsAt) - 15 * 60_000)).every(
          (reminder) => reminder.serverId !== calendar.serverId,
        ),
      );
      const inbox = await call(alice, "/calendar/invitations");
      assert.deepEqual(
        inbox.json.invitations.map((invitation: any) => invitation.event.id),
        [otherEvent.id],
      );
    });
  }

  it("keeps a departed creator's events and does not restore attendance or invitations when they rejoin", async () => {
    const roles = (await call(owner, `/role/${calendar.serverId}`)).json.roles;
    const memberRole = roles.find((role: any) => role.systemKey === "member");
    await call(owner, `/role/${calendar.serverId}/${memberRole.id}`, "PATCH", { permissions: { create_events: true } });
    const original = await createEvent();
    const created = await call(alice, eventPath(calendar), "POST", {
      name: "Created by departing member",
      startsAt: original.startsAt,
      endsAt: original.endsAt,
      channelId: calendar.channelId,
      attendeeIds: [alice.id, bob.id],
    });
    assert.equal(created.res.status, 200, JSON.stringify(created.json));
    const invitation = await database.CalendarInvitation.findOne({ where: { eventId: original.id, userId: alice.id } });
    await call(alice, `/calendar/invitations/${invitation.id}/respond`, "POST", { status: "accepted" });
    assert.equal((await call(alice, `/server/${calendar.serverId}/leave`, "DELETE")).res.status, 200);
    await assertRemoved(original);
    await assertRemoved(created.json.event);
    assert.equal((await database.CalendarEvent.findByPk(created.json.event.id)).createdBy, alice.id);
    assert.equal((await joinServer(baseUrl, calendar.serverId, owner.token, alice.token)).res.status, 200);
    assert.deepEqual((await call(alice, "/calendar/invitations")).json.invitations, []);
    await assertRemoved(original);
    await assertRemoved(created.json.event);
    const added = await call(owner, eventPath(calendar, original.id), "PATCH", { attendeeIds: [alice.id, bob.id] });
    assert.equal(added.res.status, 200, JSON.stringify(added.json));
    const fresh = await database.CalendarInvitation.findOne({ where: { eventId: original.id, userId: alice.id } });
    assert.notEqual(fresh.id, invitation.id);
    assert.equal(fresh.status, "pending");
    assert.equal(fresh.readAt, null);
  });

  it("rolls membership and calendar cleanup back together and publishes only a successful retry", async () => {
    const event = await createEvent();
    await CalendarService.markSeen(calendar.serverId, alice.id, event.id);
    const forget = CalendarService.forgetMember;
    const emitToServer = SocketService.emitToServer;
    const emitToUser = SocketService.emitToUser;
    const emissions: unknown[] = [];
    SocketService.emitToServer = async (...args) => {
      emissions.push(args);
    };
    SocketService.emitToUser = async (...args) => {
      emissions.push(args);
    };
    CalendarService.forgetMember = async (...args) => {
      await forget.apply(CalendarService, args);
      throw new Error("Injected calendar cleanup failure");
    };
    try {
      await assert.rejects(
        ServerMemberService.removeMember(calendar.serverId, alice.id),
        /Injected calendar cleanup failure/,
      );
      assert.equal(await database.ServerMember.count({ where: { serverId: calendar.serverId, userId: alice.id } }), 1);
      for (const model of [database.CalendarReminder, database.CalendarInvitation, database.CalendarRead]) {
        assert.equal(await model.count({ where: { eventId: event.id, userId: alice.id } }), 1);
      }
      assert.deepEqual(emissions, [], "rolled-back cleanup must not notify clients");
      CalendarService.forgetMember = forget;
      assert.equal(await ServerMemberService.removeMember(calendar.serverId, alice.id), true);
      await assertRemoved(event);
      assert.ok(emissions.length > 0);
    } finally {
      CalendarService.forgetMember = forget;
      SocketService.emitToServer = emitToServer;
      SocketService.emitToUser = emitToUser;
    }
  });

  it("repairs calendar remnants when retrying a membership that was already removed", async () => {
    const event = await createEvent();
    await CalendarService.markSeen(calendar.serverId, alice.id, event.id);
    await database.ServerMember.destroy({ where: { serverId: calendar.serverId, userId: alice.id } });
    assert.equal(await ServerMemberService.removeMember(calendar.serverId, alice.id), false);
    await assertRemoved(event);
    assert.equal(await database.CalendarReminder.count({ where: { eventId: event.id, userId: bob.id } }), 1);
  });

  it("commits removal and attempts every update when one socket notification fails", async () => {
    const event = await createEvent();
    await CalendarService.markSeen(calendar.serverId, alice.id, event.id);
    const emitToServer = SocketService.emitToServer;
    const emitToUser = SocketService.emitToUser;
    const emitted: string[] = [];
    SocketService.emitToUser = async (_userId, type) => {
      emitted.push(type);
      if (type === SocketEventType.CALENDAR_INVITATIONS_UPDATED) throw new Error("Injected socket outage");
    };
    SocketService.emitToServer = async (_serverId, type) => {
      emitted.push(type);
    };
    try {
      assert.equal(await ServerMemberService.removeMember(calendar.serverId, alice.id), true);
      await assertRemoved(event);
      for (const type of [
        SocketEventType.CALENDAR_INVITATIONS_UPDATED,
        SocketEventType.CALENDAR_REMINDERS_UPDATED,
        SocketEventType.CALENDAR_READ_UPDATED,
        SocketEventType.CALENDAR_UPDATED,
      ])
        assert.ok(emitted.includes(type), `${type} should be attempted despite a prior failure`);
    } finally {
      SocketService.emitToServer = emitToServer;
      SocketService.emitToUser = emitToUser;
    }
  });

  it("serializes a validated attendee edit with removal so the departed member cannot be restored", async () => {
    const event = await createEvent(calendar, false, [bob.id]);
    const bulkCreate = database.CalendarReminder.bulkCreate;
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    database.CalendarReminder.bulkCreate = async function (rows: any[], options: any) {
      if (rows.some((row) => row.eventId === event.id && row.userId === alice.id)) {
        enter();
        await gate;
      }
      return bulkCreate.call(this, rows, options);
    };
    try {
      const edit = CalendarService.save(calendar.serverId, owner.id, { attendeeIds: [alice.id, bob.id] }, event.id);
      await entered;
      // The event has validated membership but has not yet inserted the attendee.
      const removal = ServerMemberService.removeMember(calendar.serverId, alice.id);
      release();
      const [, removed] = await Promise.all([edit, removal]);
      assert.equal(removed, true);
      await assertRemoved(event);
      const rejected = await call(owner, eventPath(calendar, event.id), "PATCH", { attendeeIds: [alice.id, bob.id] });
      assert.equal(rejected.res.status, 400);
      await assertRemoved(event);
    } finally {
      release();
      database.CalendarReminder.bulkCreate = bulkCreate;
    }
  });
});
