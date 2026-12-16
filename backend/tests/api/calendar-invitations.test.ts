import { after, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { SocketEventType } from "@refract-chat/sdk";
import { apiFetch, createTestServer, createTestUser, joinServer } from "../helpers";
import database from "../../models";
import CalendarService from "../../src/services/calendar";
import NotificationSettingService from "../../src/services/notificationSetting";
import SocketService from "../../src/services/socket";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;
let httpServer: http.Server, baseUrl: string;
let owner: TestUser, alice: TestUser, bob: TestUser, outsider: TestUser;
let serverId: number, channelId: number;
const call = (user: TestUser, path: string, method = "GET", body?: any) =>
  apiFetch(baseUrl, path, { token: user.token, method, body });
const eventPath = (id?: number) => `/calendar/servers/${serverId}/events${id ? `/${id}` : ""}`;
const inbox = async (user: TestUser) => {
  const result = await call(user, "/calendar/invitations");
  assert.equal(result.res.status, 200, JSON.stringify(result.json));
  return result.json;
};
const respond = (user: TestUser, id: number, status: string) =>
  call(user, `/calendar/invitations/${id}/respond`, "POST", { status });
const create = async (attendeeIds: number[]) => {
  const result = await call(owner, eventPath(), "POST", {
    name: "Dinner",
    startsAt: new Date(Date.now() + 3600_000).toISOString(),
    endsAt: new Date(Date.now() + 7200_000).toISOString(),
    channelId,
    attendeeIds,
  });
  assert.equal(result.res.status, 200, JSON.stringify(result.json));
  return result.json.event;
};

describe("calendar invitation inbox and RSVP", () => {
  before(async () => ({ httpServer, baseUrl } = await createTestServer()));
  after(() => httpServer.close());
  beforeEach(async () => {
    owner = await createTestUser("invite-owner@test.com");
    alice = await createTestUser("invite-alice@test.com");
    bob = await createTestUser("invite-bob@test.com");
    outsider = await createTestUser("invite-outsider@test.com");
    const { json } = await call(owner, "/server", "POST", { name: "Calendar server" });
    serverId = json.server.id;
    channelId = json.channels.text.id;
    for (const person of [alice, bob]) await joinServer(baseUrl, serverId, owner.token, person.token);
    await call(owner, `/server/${serverId}`, "PATCH", { calendarsEnabled: true });
  });

  it("invites newly added attendees privately, excludes the immutable creator, and preserves existing RSVP/read state", async () => {
    const emissions: Array<{ userId: number; invitationId?: number }> = [];
    const emit = SocketService.emitToUser;
    SocketService.emitToUser = async (userId, type, payload: any) => {
      if (type === SocketEventType.CALENDAR_INVITATIONS_UPDATED) emissions.push({ userId, ...payload });
    };
    try {
      const event = await create([owner.id, alice.id]);
      assert.deepEqual(event.attendeeResponses, { [owner.id]: "accepted", [alice.id]: "pending" });
      assert.deepEqual(
        emissions.map((entry) => entry.userId),
        [alice.id],
      );
      assert.equal((await inbox(owner)).invitations.length, 0);
      const first = (await inbox(alice)).invitations[0];
      assert.equal(first.invitedBy, owner.id);
      assert.equal((await respond(alice, first.id, "tentative")).res.status, 200);
      const old = await database.CalendarInvitation.findByPk(first.id);
      const saved = {
        id: old.id,
        status: old.status,
        readAt: old.readAt.getTime(),
        createdAt: old.createdAt.getTime(),
        updatedAt: old.updatedAt.getTime(),
      };
      emissions.length = 0;
      await call(owner, eventPath(event.id), "PATCH", { name: "Updated dinner", attendeeIds: [owner.id, alice.id] });
      assert.equal(emissions.length, 0);
      const same = await old.reload();
      assert.deepEqual(
        {
          id: same.id,
          status: same.status,
          readAt: same.readAt.getTime(),
          createdAt: same.createdAt.getTime(),
          updatedAt: same.updatedAt.getTime(),
        },
        saved,
      );
      const roles = (await call(owner, `/role/${serverId}`)).json.roles;
      const role = roles.find((item: any) => item.systemKey === "member");
      await call(owner, `/role/${serverId}/${role.id}`, "PATCH", { permissions: { update_events: true } });
      const updated = await call(alice, eventPath(event.id), "PATCH", {
        attendeeIds: [owner.id, alice.id, bob.id],
        createdBy: alice.id,
      });
      assert.equal(updated.res.status, 200, JSON.stringify(updated.json));
      assert.equal(updated.json.event.createdBy, owner.id);
      assert.deepEqual(
        emissions.map((entry) => entry.userId),
        [bob.id],
      );
      const added = (await inbox(bob)).invitations[0];
      assert.equal(added.invitedBy, alice.id);
      assert.equal(added.status, "pending");
      assert.equal(added.readAt, null);
    } finally {
      SocketService.emitToUser = emit;
    }
  });

  it("marks only the authenticated user's invitations read without changing RSVPs", async () => {
    await create([alice.id, bob.id]);
    await create([alice.id]);
    const all = await inbox(alice);
    assert.equal(all.unreadCount, 2);
    assert.equal((await call(bob, `/calendar/invitations/${all.invitations[0].id}/read`, "POST")).res.status, 404);
    assert.equal((await call(alice, `/calendar/invitations/${all.invitations[0].id}/read`, "POST")).res.status, 200);
    assert.equal((await inbox(alice)).unreadCount, 1);
    assert.equal((await call(alice, "/calendar/invitations/read", "POST")).res.status, 200);
    const read = await inbox(alice);
    assert.equal(read.unreadCount, 0);
    assert.ok(read.invitations.every((entry: any) => entry.status === "pending"));
    assert.equal((await inbox(bob)).unreadCount, 1);
    assert.equal((await inbox(outsider)).invitations.length, 0);
  });

  it("accepts the three RSVP choices only for the recipient and exposes responses in event detail and ranges", async () => {
    const event = await create([alice.id]);
    const invitation = (await inbox(alice)).invitations[0];
    assert.equal((await respond(owner, invitation.id, "accepted")).res.status, 404);
    assert.equal((await respond(outsider, invitation.id, "accepted")).res.status, 404);
    for (const status of ["pending", "yes", ""])
      assert.equal((await respond(alice, invitation.id, status)).res.status, 400);
    for (const status of ["accepted", "tentative", "declined"]) {
      const result = await respond(alice, invitation.id, status);
      assert.equal(result.res.status, 200, JSON.stringify(result.json));
      assert.equal(result.json.invitation.status, status);
      assert.ok(result.json.invitation.readAt);
      assert.equal((await call(owner, eventPath(event.id))).json.event.attendeeResponses[alice.id], status);
    }
    const from = new Date(Date.now()).toISOString(),
      to = new Date(Date.now() + 86400_000).toISOString();
    const ranged = await call(owner, `${eventPath()}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    assert.equal(ranged.json.events[0].attendeeResponses[alice.id], "declined");
  });

  it("reminds and tags only invitees who accepted, retaining the response when rescheduled", async () => {
    const event = await create([alice.id, bob.id]);
    const invitation = (await inbox(alice)).invitations[0];
    let due = Date.parse(event.startsAt) - 15 * 60_000;
    // nobody is reminded of an event they have not said they are coming to
    assert.equal((await CalendarService.pendingReminders(alice.id, due)).length, 0);
    await respond(alice, invitation.id, "tentative");
    assert.equal((await CalendarService.pendingReminders(alice.id, due)).length, 0);
    await respond(alice, invitation.id, "accepted");
    assert.equal((await CalendarService.pendingReminders(alice.id, due)).length, 1);
    await respond(alice, invitation.id, "declined");
    assert.equal((await CalendarService.pendingReminders(alice.id, due)).length, 0);
    await respond(bob, (await inbox(bob)).invitations[0].id, "accepted");
    await CalendarService.sweep(due);
    const message = await database.Message.findOne({ where: { systemType: "calendar_event_reminder" } });
    assert.ok(message);
    assert.ok(!message.content.includes(`<@user:${alice.id}>`));
    assert.ok(message.content.includes(`<@user:${bob.id}>`));
    const later = new Date(Date.parse(event.startsAt) + 60_000).toISOString();
    await call(owner, eventPath(event.id), "PATCH", { startsAt: later });
    due = Date.parse(later) - 15 * 60_000;
    assert.equal((await inbox(alice)).invitations[0].status, "declined");
    assert.equal((await CalendarService.pendingReminders(alice.id, due)).length, 0);
    await respond(alice, invitation.id, "accepted");
    assert.equal((await CalendarService.pendingReminders(alice.id, due)).length, 1);
  });

  it("tells a new invitee's clients to alert them only where their own settings allow it", async () => {
    const original = SocketService.emitToUser;
    const told: Array<[number, any]> = [];
    SocketService.emitToUser = async (...args: any[]) => {
      if (args[1] === SocketEventType.CALENDAR_INVITATIONS_UPDATED) told.push([args[0], args[2]]);
    };
    try {
      const first = await create([alice.id]);
      const invitation = await database.CalendarInvitation.findOne({ where: { eventId: first.id } });
      assert.deepEqual(told, [[alice.id, { invitationId: invitation.id, notify: true }]]);
      // taking someone off an event changes their inbox without alerting them
      told.length = 0;
      await call(owner, eventPath(first.id), "PATCH", { attendeeIds: [] });
      assert.deepEqual(told, [[alice.id, { invitationId: invitation.id }]]);

      const quiet: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
        [
          "Do Not Disturb",
          () => database.User.update({ chosenStatus: "dnd" }, { where: { id: alice.id } }),
          () => database.User.update({ chosenStatus: "online" }, { where: { id: alice.id } }),
        ],
        [
          "a muted server",
          () => NotificationSettingService.updateServer(alice.id, serverId, { muted: true }),
          () => NotificationSettingService.updateServer(alice.id, serverId, { muted: false }),
        ],
        [
          "a channel set to nothing",
          () => NotificationSettingService.updateChannel(alice.id, channelId, { level: "nothing" }),
          () => NotificationSettingService.updateChannel(alice.id, channelId, { level: "all" }),
        ],
        [
          "a muted inviter",
          () => database.UserPeerSetting.create({ userId: alice.id, peerId: owner.id, isMuted: true }),
          () => database.UserPeerSetting.destroy({ where: {} }),
        ],
      ];
      for (const [label, apply, lift] of quiet) {
        told.length = 0;
        await apply();
        await create([alice.id]);
        // the invitation still arrives in the inbox; it only does so quietly
        assert.equal(told.length, 1, label);
        assert.equal(told[0][1].notify, undefined, label);
        await lift();
      }
      told.length = 0;
      await create([alice.id]);
      assert.equal(told[0][1].notify, true);
      assert.equal((await inbox(alice)).invitations.length, 5);
    } finally {
      SocketService.emitToUser = original;
    }
  });

  it("hides invitations and refuses RSVP after channel access or calendar access is lost", async () => {
    const event = await create([alice.id]);
    const invitation = (await inbox(alice)).invitations[0];
    await call(owner, `/server/${serverId}`, "PATCH", { calendarsEnabled: false });
    assert.equal((await inbox(alice)).unreadCount, 0);
    await call(alice, "/calendar/invitations/read", "POST");
    assert.equal((await database.CalendarInvitation.findByPk(invitation.id)).readAt, null);
    assert.equal((await respond(alice, invitation.id, "accepted")).res.status, 404);
    await call(owner, `/server/${serverId}`, "PATCH", { calendarsEnabled: true });
    assert.equal((await inbox(alice)).unreadCount, 1);
    await call(owner, `/channel/server/${serverId}/${channelId}`, "PATCH", { isPrivate: true, accessRoleIds: [] });
    assert.equal((await inbox(alice)).invitations.length, 0);
    await call(alice, "/calendar/invitations/read", "POST");
    assert.equal((await database.CalendarInvitation.findByPk(invitation.id)).readAt, null);
    assert.equal((await respond(alice, invitation.id, "tentative")).res.status, 404);
    assert.equal((await call(alice, `/calendar/invitations/${invitation.id}/read`, "POST")).res.status, 404);
    assert.equal((await database.CalendarInvitation.findByPk(invitation.id)).status, "pending");
    assert.ok(await database.CalendarEvent.findByPk(event.id));
  });

  it("deletes invitations on removal and membership/server deletion; readding starts a new invitation", async () => {
    const event = await create([alice.id, bob.id]);
    const old = (await inbox(alice)).invitations[0];
    await respond(alice, old.id, "declined");
    await call(owner, eventPath(event.id), "PATCH", { attendeeIds: [bob.id] });
    assert.equal(await database.CalendarInvitation.findByPk(old.id), null);
    assert.equal((await respond(alice, old.id, "accepted")).res.status, 404);
    await call(owner, eventPath(event.id), "PATCH", { attendeeIds: [alice.id, bob.id] });
    const fresh = (await inbox(alice)).invitations[0];
    assert.notEqual(fresh.id, old.id);
    assert.equal(fresh.status, "pending");
    assert.equal(fresh.readAt, null);
    await call(alice, `/server/${serverId}/leave`, "DELETE");
    assert.equal(await database.CalendarInvitation.count({ where: { userId: alice.id } }), 0);
    assert.equal((await inbox(bob)).invitations.length, 1);
    await call(owner, eventPath(event.id), "DELETE");
    assert.equal(await database.CalendarInvitation.count(), 0);
    await create([bob.id]);
    await call(owner, `/server/${serverId}`, "DELETE");
    assert.equal(await database.CalendarInvitation.count(), 0);
  });

  it("marks only the inbox snapshot read when a new invitation arrives during the request", async () => {
    await create([alice.id]);
    const find = database.CalendarInvitation.findAll;
    let injected = false;
    database.CalendarInvitation.findAll = async function (options: any) {
      const rows = await find.call(this, options);
      if (!injected && options.where?.userId === alice.id && options.where?.readAt === null) {
        injected = true;
        await create([alice.id]);
      }
      return rows;
    };
    try {
      assert.equal((await call(alice, "/calendar/invitations/read", "POST")).res.status, 200);
    } finally {
      database.CalendarInvitation.findAll = find;
    }
    assert.ok(injected);
    const result = await inbox(alice);
    assert.equal(result.invitations.length, 2);
    assert.equal(result.unreadCount, 1);
    assert.equal(result.invitations[0].readAt, null);
  });

  it("clears invitations and attendees when the linked channel is deleted", async () => {
    const event = await create([alice.id, bob.id]);
    const removed = await call(owner, `/channel/server/${serverId}/${channelId}`, "DELETE");
    assert.equal(removed.res.status, 200, JSON.stringify(removed.json));
    assert.equal(await database.CalendarInvitation.count(), 0);
    // the creator attends without a channel; everyone chosen from it is gone
    assert.deepEqual(
      (await database.CalendarReminder.findAll()).map((row: any) => row.userId),
      [owner.id],
    );
    assert.equal((await database.CalendarEvent.findByPk(event.id)).channelId, null);
  });
});
