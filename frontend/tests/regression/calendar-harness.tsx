import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import {
  api,
  buildOpenStreetMapLocation,
  SocketEventType,
  type ICalendarEvent,
  type ICalendarInvitation,
  type ICalendarReminder,
} from "@refract-chat/sdk";
import { CalendarView } from "../../src/components/calendar/CalendarView";
import { CalendarSidebarEntry } from "../../src/components/calendar/CalendarSidebarEntry";
import { CalendarInvitationBridge } from "../../src/components/CalendarInvitationBridge";
import { CalendarReminderBridge } from "../../src/components/CalendarReminderBridge";
import { NotificationsSettings } from "../../src/components/settings/NotificationsSettings";
import { ShellContext, type ShellContextValue } from "../../src/components/shell/ShellContext";
import { PreferencesProvider, deliver, user, useSocket, setSocketConnected } from "./contexts";
import { useServer } from "../../src/hooks/useServers";
import { serverStore } from "../../src/lib/stores/serverStore";
import { serverMemberStore } from "../../src/lib/stores/serverMemberStore";
import { calendarInvitationStore } from "../../src/lib/stores/calendarInvitationStore";
import { calendarStore } from "../../src/lib/stores/calendarStore";
import { appAudio } from "../../src/lib/audio";
import { OPEN_CALENDAR_EVENT, type CalendarDestination } from "../../src/lib/calendarNavigation";
import "./styles.css";

const query = new URLSearchParams(location.search);
const readOnly = query.has("readOnly");
const today = new Date();
const atHour = (hour: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour).toISOString();
const base = {
  serverId: 1,
  createdBy: 1,
  banner: null,
  allDay: false,
  description: "Bring your favourite game.",
  location: null,
  channelId: null,
  attendeeIds: [1, 2],
  createdAt: today.toISOString(),
  updatedAt: today.toISOString(),
};
let events: ICalendarEvent[] = [
  { ...base, id: 41, name: "Morning gaming", startsAt: atHour(10), endsAt: atHour(11) },
  { ...base, id: 42, name: "Afternoon catch-up", startsAt: atHour(14), endsAt: atHour(15) },
];
const fixtureBanner =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300"><rect width="900" height="300" fill="#243c59"/><circle cx="720" cy="130" r="90" fill="#d8b764"/><path d="M0 300L210 90L430 300L570 120L800 300" fill="#528f8b"/></svg>',
  );
if (query.has("richEvent") || query.has("longEvent")) {
  Object.assign(events[0], {
    banner: {
      guid: "calendar-banner",
      url: fixtureBanner,
      filename: "banner.png",
      extension: "png",
      size: 100,
      createdAt: today.toISOString(),
    },
    description: query.has("longEvent")
      ? Array.from(
          { length: 40 },
          (_, index) => `Schedule note ${index + 1}: bring your favourite game and meet the team at the venue.`,
        ).join("\n")
      : "Meet up for a relaxed evening of games, planning and catching up. Bring your favourite game and a snack to share.",
    channelId: 10,
    attendeeIds: [1, 2, 3, 4],
    attendeeResponses: { 1: "accepted", 2: "pending", 3: "declined", 4: "tentative" },
    location: buildOpenStreetMapLocation(-31.9523, 115.8613, 14),
  });
}
// under way at seven in the morning, when the specs open the page: it can be deleted, but no longer changed
if (query.has("startedEvent")) Object.assign(events[0], { startsAt: atHour(5), endsAt: atHour(9) });
const seen = new Set<number>();
let holdUnread = false;
let pendingUnreadSnapshot: Promise<void> | null = null;
const unreadReleases: (() => void)[] = [];
const calls: { method: string; args: unknown[] }[] = [];
let pending: ICalendarReminder[] = [];
let failUpdate = false;
let failUpload = false;
let holdUpload = false;
let releaseUpload: (() => void) | null = null;
let holdActions = false;
const heldActions = new Map<string, () => void>();
const heldMemberChannels = new Set<number>();
const heldMemberRequests = new Map<number, (() => void)[]>();
const failedMemberChannels = new Set<number>();
const waitForAction = (action: string) =>
  holdActions ? new Promise<void>((resolve) => heldActions.set(action, resolve)) : Promise.resolve();
const sounds: string[] = [];
(appAudio as any).play = (name: string) => {
  sounds.push(name);
};
Object.assign(user, {
  preferences: {
    enableDesktopNotifications: query.has("desktopNotifications"),
    calendarRemindersEnabled: true,
    calendarReminderMinutes: 15,
  },
});
const server = {
  id: 1,
  guid: "calendar-server",
  createdBy: readOnly ? 2 : 1,
  name: "Calendar Club",
  description: null,
  icon: null,
  banner: null,
  color: null,
  config: JSON.stringify({ calendarsEnabled: true }),
  createdAt: today.toISOString(),
  updatedAt: today.toISOString(),
  members: [1, 2, 3, 4, 5].map((id) => ({
    userId: id,
    serverId: 1,
    nickname: null,
    roles: [],
    user: {
      id,
      guid: `user-${id}`,
      username: ({ 1: "owner", 2: "friend", 3: "outsider", 4: "teammate", 5: "helperbot" } as Record<number, string>)[
        id
      ],
      // ?federatedTeammate: a member whose account is on another instance, held under their full address
      ...(id === 4 && query.has("federatedTeammate")
        ? { username: "teammate@remote.example", instance: "remote.example", displayName: "Teammate" }
        : {}),
      isBot: id === 5,
      icon: null,
      banner: null,
      createdAt: today.toISOString(),
      updatedAt: today.toISOString(),
    },
    createdAt: today.toISOString(),
    updatedAt: today.toISOString(),
  })),
};
api.server.getUserServers = async () => ({ success: true, servers: [server] }) as any;
const channels = [
  { id: 10, name: "General" },
  { id: 20, name: "Raid room" },
].map((channel) => ({
  ...channel,
  guid: `calendar-channel-${channel.id}`,
  serverId: 1,
  type: "SERVER_TEXT",
  createdAt: today.toISOString(),
  updatedAt: today.toISOString(),
}));
api.server.getServerChannels = async () => ({ success: true, channels, categories: [] }) as any;
api.channel.getChannelMembers = async (channelId) => {
  calls.push({ method: "channelMembers", args: [channelId] });
  const ids = channelId === 10 ? [1, 2, 5] : channelId === 20 ? [1, 4] : [];
  const members = server.members.filter((member) => ids.includes(member.userId)).map((member) => member.user);
  if (heldMemberChannels.has(channelId))
    await new Promise<void>((resolve) =>
      heldMemberRequests.set(channelId, [...(heldMemberRequests.get(channelId) ?? []), resolve]),
    );
  if (failedMemberChannels.has(channelId))
    throw { code: "internal_server_error", message: "Channel members could not be loaded" };
  calls.push({ method: "channelMembersResolved", args: [channelId] });
  return { success: true, members } as any;
};
api.role.listServerRoles = async () => ({ success: true, roles: [] });
api.media.uploadMediaFile = async (input) => {
  calls.push({
    method: "mediaUpload",
    args: [{ mediaType: input.mediaType, filename: input.filename, crop: input.crop }],
  });
  if (holdUpload) {
    // as the real request: it waits for its answer, and fails at once when its signal is aborted
    await new Promise<void>((resolve, reject) => {
      releaseUpload = resolve;
      input.signal?.addEventListener("abort", () => {
        calls.push({ method: "mediaUploadAborted", args: [input.filename] });
        reject({ code: "internal_server_error", message: "canceled" });
      });
    });
  }
  if (failUpload) throw { code: "invalid_parameters", message: "Banner upload refused" };
  // The server does not serve an upload until something uses it: this address fails like the real one.
  return {
    success: true,
    media: { id: 501, guid: "uploaded-calendar-banner", url: "/api/v1/media/server_banner/uploaded-calendar-banner" },
  };
};
api.user.updateUserPreferences = async (preferences) => {
  calls.push({ method: "preferences", args: [preferences] });
  return { success: true } as any;
};
const unread = () => ({
  success: true as const,
  count: events.filter((event) => !seen.has(event.id)).length,
  eventIds: events.filter((event) => !seen.has(event.id)).map((event) => event.id),
});
api.calendar.list = async (_serverId, range) => {
  calls.push({ method: "list", args: [range] });
  return { success: true, events: [...events] };
};
api.calendar.get = async (_serverId, id) => ({ success: true, event: events.find((event) => event.id === id)! });
api.calendar.unread = async () => {
  const snapshot = unread();
  if (holdUnread) await new Promise<void>((resolve) => unreadReleases.push(resolve));
  return snapshot;
};
api.calendar.markSeen = async (_serverId, id) => {
  seen.add(id);
  calls.push({ method: "seen", args: [id] });
  return unread();
};
api.calendar.create = async (_serverId, input) => {
  const event = { ...base, ...input, banner: null, id: 43 + events.length } as ICalendarEvent;
  events.push(event);
  calls.push({ method: "create", args: [input] });
  return { success: true, event };
};
api.calendar.update = async (_serverId, id, input) => {
  calls.push({ method: "update", args: [id, input] });
  if (failUpdate) throw { code: "insufficient_permissions", message: "Event update refused" };
  const event = { ...events.find((entry) => entry.id === id)!, ...input, banner: null } as ICalendarEvent;
  events = events.map((entry) => (entry.id === id ? event : entry));
  return { success: true, event };
};
api.calendar.remove = async (_serverId, id) => {
  events = events.filter((event) => event.id !== id);
  calls.push({ method: "remove", args: [id] });
  return { success: true };
};
// invitations in the inbox, newest first, as the server lists them
let invitations: ICalendarInvitation[] = [];
api.calendar.invitations = async () => ({
  success: true,
  invitations: [...invitations],
  unreadCount: invitations.filter((invitation) => !invitation.readAt).length,
});
api.calendar.markInvitationRead = async (id) => {
  calls.push({ method: "invitationRead", args: [id] });
  invitations = invitations.map((invitation) =>
    invitation.id === id ? { ...invitation, readAt: new Date().toISOString() } : invitation,
  );
  return { success: true };
};
api.calendar.pendingReminders = async () => {
  calls.push({ method: "pending", args: [] });
  return { success: true, reminders: [...pending] };
};
api.calendar.dismissReminder = async (id) => {
  pending = pending.filter((reminder) => reminder.id !== id);
  calls.push({ method: "dismiss", args: [id] });
  await waitForAction("dismiss");
  return { success: true };
};
api.calendar.snoozeReminder = async (id) => {
  pending = pending.filter((reminder) => reminder.id !== id);
  calls.push({ method: "snooze", args: [id] });
  await waitForAction("snooze");
  return { success: true };
};
serverStore.events({ userId: 1 } as any);
serverMemberStore.events({ userId: 1 } as any);
calendarInvitationStore.events({ userId: 1 } as any);
await serverStore.load();

const fixture = {
  calls,
  sounds,
  seen,
  events: () => events,
  removeMemberFromEvents: (userId: number, membershipOnly = false) => {
    const changed = events.filter((event) => event.attendeeIds.includes(userId));
    events = events.map((event) => ({
      ...event,
      attendeeIds: event.attendeeIds.filter((id) => id !== userId),
      attendeeResponses: Object.fromEntries(
        Object.entries(event.attendeeResponses ?? {}).filter(([id]) => Number(id) !== userId),
      ),
    }));
    if (membershipOnly) {
      deliver(SocketEventType.SERVER_MEMBER_LEFT, { serverId: 1, userId });
      return;
    }
    for (const event of changed)
      deliver(SocketEventType.CALENDAR_UPDATED, { serverId: event.serverId, eventId: event.id, change: "updated" });
  },
  holdUnreadSnapshot: () => {
    holdUnread = true;
    pendingUnreadSnapshot = calendarStore.loadUnread(1);
  },
  pendingUnreadSnapshots: () => unreadReleases.length,
  releaseUnreadSnapshot: async () => {
    holdUnread = false;
    for (const release of unreadReleases.splice(0)) release();
    await pendingUnreadSnapshot;
  },
  calendarState: () => calendarStore.get(1),
  holdMembers: (channelId: number) => heldMemberChannels.add(channelId),
  releaseMembers: (channelId: number) => {
    heldMemberChannels.delete(channelId);
    for (const release of heldMemberRequests.get(channelId) ?? []) release();
    heldMemberRequests.delete(channelId);
  },
  failMembers: (channelId: number, fail: boolean) =>
    fail ? failedMemberChannels.add(channelId) : failedMemberChannels.delete(channelId),
  setFailure: (value: boolean) => {
    failUpdate = value;
  },
  failUpload: (value: boolean) => {
    failUpload = value;
  },
  holdUpload: () => {
    holdUpload = true;
  },
  releaseUpload: () => {
    holdUpload = false;
    releaseUpload?.();
    releaseUpload = null;
  },
  holdActions: () => {
    holdActions = true;
  },
  releaseAction: (action: string) => {
    heldActions.get(action)?.();
    heldActions.delete(action);
  },
  deliver,
  setSocketConnected,
  remind(stage: "initial" | "snoozed" = "initial", silent = false, id = 9) {
    const event = {
      ...events[0],
      startsAt: new Date(Date.now() + (stage === "initial" ? 15 : 5) * 60000).toISOString(),
      endsAt: new Date(Date.now() + 3600000).toISOString(),
    };
    pending = [
      {
        id,
        userId: 1,
        serverId: 1,
        serverName: server.name,
        event,
        dueAt: new Date().toISOString(),
        stage,
        canSnooze: stage === "initial",
      },
    ];
    if (!silent) deliver(SocketEventType.CALENDAR_REMINDER, pending[0]);
  },
  /** Someone invites this user to the first event; `notify` is the server's word on whether to alert them. */
  invite(notify = true, id = 801) {
    invitations = [
      {
        id,
        event: events[0],
        serverName: server.name,
        invitedBy: 2,
        status: "pending",
        readAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      ...invitations.filter((invitation) => invitation.id !== id),
    ];
    deliver(SocketEventType.CALENDAR_INVITATIONS_UPDATED, { invitationId: id, ...(notify ? { notify: true } : {}) });
  },
  /** The invitation is answered on another device. */
  answerElsewhere(id = 801) {
    invitations = invitations.map((invitation) =>
      invitation.id === id ? { ...invitation, status: "accepted", readAt: new Date().toISOString() } : invitation,
    );
    deliver(SocketEventType.CALENDAR_INVITATIONS_UPDATED, { invitationId: id });
  },
  clearReminders() {
    pending = [];
    deliver(SocketEventType.CALENDAR_REMINDERS_UPDATED, { reminderId: 9 });
  },
};
(window as any).calendarFixture = fixture;

function Fixture() {
  const currentServer = useServer(1)!;
  const [eventId, setEventId] = useState<number | undefined>();
  const [showSettings, setShowSettings] = useState(query.has("settings"));
  const { socket } = useSocket();
  useEffect(() => {
    const off = Object.entries(calendarStore.events({ userId: 1 } as any)).map(([name, handler]) =>
      socket.on(name, handler),
    );
    const open = (event: Event) => {
      setEventId((event as CustomEvent<CalendarDestination>).detail.eventId);
    };
    window.addEventListener(OPEN_CALENDAR_EVENT, open);
    return () => {
      off.forEach((unsubscribe) => unsubscribe());
      window.removeEventListener(OPEN_CALENDAR_EVENT, open);
    };
  }, [socket]);
  const shell = {
    openCalendar: (_serverId: number, id?: number) => setEventId(id),
    openChannel: () => {},
  } as ShellContextValue;
  return (
    <PreferencesProvider>
      <ShellContext.Provider value={shell}>
        <div style={{ height: "100vh", display: "flex" }}>
          <aside style={{ width: 210, flexShrink: 0 }}>
            <CalendarSidebarEntry server={currentServer} />
            <button onClick={() => setShowSettings((value) => !value)}>Notification settings</button>
            <button onClick={() => serverStore.update(1, { config: JSON.stringify({ calendarsEnabled: false }) })}>
              Disable calendar
            </button>
          </aside>
          <main style={{ flex: 1, minWidth: 0, overflow: "auto", display: "flex" }}>
            {showSettings ? <NotificationsSettings /> : <CalendarView serverId={1} eventId={eventId} />}
          </main>
        </div>
        <CalendarReminderBridge />
        <CalendarInvitationBridge />
        <Toaster />
      </ShellContext.Provider>
    </PreferencesProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
