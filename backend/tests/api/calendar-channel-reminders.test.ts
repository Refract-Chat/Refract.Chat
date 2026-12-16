import { after, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import database from "../../models";
import CalendarChannelReminderService from "../../src/services/calendarChannelReminder";
import MessageService from "../../src/services/message";
import ServerMemberService from "../../src/services/serverMember";
import { apiFetch, createTestServer, createTestUser } from "../helpers";

type TestUser = Awaited<ReturnType<typeof createTestUser>>;

describe("calendar channel system reminders", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let owner: TestUser;
  let attendee: TestUser;
  let serverId: number;
  let channelId: number;
  let voiceId: number;
  let now: number;
  const messages = () => database.Message.findAll({ where: { systemType: "calendar_event_reminder" } });
  const event = async (changes: Record<string, unknown> = {}) => {
    const row = await database.CalendarEvent.create({
      serverId,
      createdBy: owner.id,
      name: "Gaming session",
      startsAt: new Date(now + 15 * 60_000),
      endsAt: new Date(now + 75 * 60_000),
      allDay: false,
      channelId,
      ...changes,
    });
    await database.CalendarReminder.create({ eventId: row.id, userId: attendee.id });
    // the notice names who is coming: the attendee has accepted unless a test says otherwise
    await database.CalendarInvitation.create({
      eventId: row.id,
      serverId,
      userId: attendee.id,
      invitedBy: owner.id,
      status: "accepted",
    });
    return row;
  };

  before(async () => ({ httpServer, baseUrl } = await createTestServer()));
  beforeEach(async () => {
    now = Date.now();
    owner = await createTestUser("calendar-channel-owner@test.com");
    attendee = await createTestUser("calendar-channel-attendee@test.com");
    const result = await apiFetch(baseUrl, "/server", {
      token: owner.token,
      method: "POST",
      body: { name: "Calendar reminders" },
    });
    assert.equal(result.res.status, 200, JSON.stringify(result.json));
    serverId = result.json.server.id;
    channelId = result.json.channels.text.id;
    voiceId = result.json.channels.voice.id;
    await database.Server.update({ config: JSON.stringify({ calendarsEnabled: true }) }, { where: { id: serverId } });
    await ServerMemberService.addMember(serverId, attendee.id);
  });
  after(() => httpServer.close());

  it("writes one authorless system message and durable marker under concurrent sweeps", async () => {
    const scheduled = await event();
    await Promise.all([CalendarChannelReminderService.sweep(now), CalendarChannelReminderService.sweep(now)]);
    await CalendarChannelReminderService.sweep(now + 30_000);
    const rows = await messages();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].createdBy, null);
    assert.equal(rows[0].channelId, channelId);
    assert.match(rows[0].content, /Gaming session starts in 15 minutes/);
    assert.ok(rows[0].content.includes(`<@user:${attendee.id}>`));
    assert.deepEqual(rows[0].mentionUserIds, []);
    assert.deepEqual(rows[0].mentionDirectUserIds, []);
    assert.ok((await scheduled.reload()).channelReminderSentAt);
    const read = await apiFetch(baseUrl, "/read", { token: attendee.token });
    assert.equal(read.json.serverMentionCounts[serverId] ?? 0, 0);
    assert.equal(read.json.unreadCounts[channelId] ?? 0, 0);
  });

  it("skips all-day, voice, unlinked, expired and not-yet-due events", async () => {
    await event({ allDay: true });
    await event({ channelId: voiceId });
    await event({ channelId: null });
    await event({ startsAt: new Date(now) });
    await event({ startsAt: new Date(now + 15 * 60_000 + 1) });
    await CalendarChannelReminderService.sweep(now);
    assert.equal((await messages()).length, 0);
  });

  it("respects the server switch and a linked channel's actual server", async () => {
    const scheduled = await event();
    await database.Server.update({ config: "{}" }, { where: { id: serverId } });
    await CalendarChannelReminderService.sweep(now);
    assert.equal((await messages()).length, 0);
    await database.Server.update({ config: '{"calendarsEnabled":true}' }, { where: { id: serverId } });
    const other = await apiFetch(baseUrl, "/server", {
      token: owner.token,
      method: "POST",
      body: { name: "Other server" },
    });
    await scheduled.update({ channelId: other.json.channels.text.id });
    await CalendarChannelReminderService.sweep(now);
    assert.equal((await messages()).length, 0);
  });

  it("names the creator and those who accepted, not everyone who was asked", async () => {
    for (const status of ["pending", "tentative", "declined"]) {
      const scheduled = await event({ name: `Asked ${status}` });
      await database.CalendarReminder.create({ eventId: scheduled.id, userId: owner.id });
      await database.CalendarInvitation.update({ status }, { where: { eventId: scheduled.id } });
    }
    await CalendarChannelReminderService.sweep(now);
    const rows = await messages();
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.ok(row.content.includes(`<@user:${owner.id}>`), row.content);
      assert.ok(!row.content.includes(`<@user:${attendee.id}>`), row.content);
    }
  });

  it("keeps private-channel mentions away from attendees without access", async () => {
    await event();
    await database.Channel.update({ isPrivate: true }, { where: { id: channelId } });
    await CalendarChannelReminderService.sweep(now);
    const [message] = await messages();
    assert.deepEqual(message.mentionUserIds, []);
    assert.ok(!message.content.includes(`<@user:${attendee.id}>`));
    const read = await apiFetch(baseUrl, "/read", { token: attendee.token });
    assert.equal(read.json.serverMentionCounts[serverId] ?? 0, 0);
  });

  it("does not elevate injected title mentions or tag someone who left", async () => {
    await event({ name: `Sneaky <@everyone> <@user:${owner.id}>` });
    await database.ServerMember.destroy({ where: { serverId, userId: attendee.id } });
    await CalendarChannelReminderService.sweep(now);
    const [message] = await messages();
    assert.equal(message.mentionEveryone, false);
    assert.ok(!message.mentionUserIds?.length);
    assert.ok(!message.content.includes(`<@user:${attendee.id}>`));
  });

  it("rolls back the message and delivery marker together when persistence fails", async () => {
    const scheduled = await event();
    const create = MessageService.createServerEvent;
    MessageService.createServerEvent = async (...args) => {
      await create.apply(MessageService, args);
      throw new Error("simulated failure after message insertion");
    };
    try {
      await CalendarChannelReminderService.sweep(now);
    } finally {
      MessageService.createServerEvent = create;
    }
    assert.equal((await messages()).length, 0);
    assert.equal((await scheduled.reload()).channelReminderSentAt, null);
    await CalendarChannelReminderService.sweep(now);
    assert.equal((await messages()).length, 1);
    assert.ok((await scheduled.reload()).channelReminderSentAt);
  });
});
