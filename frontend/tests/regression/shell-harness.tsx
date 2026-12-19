import { Fragment, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { api, SocketEventType, type IUserInstanceRole, type IUserVault, type IVaultWrite } from "@refract-chat/sdk";
import { DataBootstrap } from "../../src/components/DataBootstrap";
import { useCurrentUser } from "../../src/hooks/useCurrentUser";
import { usePendingApprovals } from "../../src/hooks/useInstanceConfig";
import { NotificationSettingsProvider } from "../../src/contexts/NotificationSettingsContext";
import { ThemeProvider } from "../../src/contexts/ThemeContext";
import ModernShell from "../../src/components/shell/ModernShell";
import { InstanceManageDialog } from "../../src/components/InstanceManageDialog";
import { SettingsDialog, openUserSettings } from "../../src/components/SettingsDialog";
import { HotkeysBridge } from "../../src/components/HotkeysBridge";
import { VoiceMoveBridge } from "../../src/components/VoiceMoveBridge";
import { ChannelView } from "../../src/components/ChannelView.tsx?shellConversationRegression";
// the app's persistent call surfaces: the activity's page follows the shell's call, as the call
// panel does, and the stream player the stage's call and tracks
import { ActivityHost } from "../../src/components/activities/ActivityHost";
import { PopOutHost } from "../../src/components/PopOutHost";
import { canPopOut } from "../../src/lib/popOut";
import { FloatingStreamPlayer } from "../../src/components/FloatingStreamPlayer.tsx?shellStageRegression";
import { control as streamControl } from "./stream-focus-contexts";
import { getPrivateChannelDisplayName } from "../../src/lib/channelNames";
import { useOpenConversation } from "../../src/hooks/useOpenConversation";
import { callContentFocus } from "../../src/lib/callContentFocus";
import { messageStore } from "../../src/lib/stores/messageStore";
import { callBarAnchor } from "../../src/lib/floatingPlayer";
import { Toaster } from "../../src/components/ui/sonner";
import { installAdminUsersFixture } from "./admin-users-fixture";
import { installAdminInstancesFixture } from "./admin-instances-fixture";
import { installInstanceConfigFixture } from "./instance-config-fixture";
import { createSearchMock } from "./searchMock";
import {
  audioSettingsUpdates,
  deliver,
  user,
  livekitState,
  cameraFixture,
  voiceJoins,
  voiceLeaves,
  setAuthInstanceRole,
  PreferencesProvider,
  socketEmits,
  socketAnswers,
} from "./contexts";
import { useMovedData } from "./movedData";
import "./styles.css";

// The app opens the dock across the top-left. Most specs were written against the
// bottom dock, so they start from it unless they ask for the app's own default.
const dockStorageKey = "refract:fusion-dock";
if (!new URLSearchParams(location.search).has("appDockDefault") && localStorage.getItem(dockStorageKey) === null)
  localStorage.setItem(
    dockStorageKey,
    JSON.stringify({
      pinned: false,
      position: null,
      relative: null,
      edge: "bottom",
      side: "left",
      bottomSide: null,
      topOffset: 1,
    }),
  );

// Keep the production providers, navigation, page bodies, call bar and message
// reader. Only authentication, socket delivery, voice transport and API are fixtures.
const serverFavouritesFixture = new URLSearchParams(location.search).has("serverFavourites");
const glassPreferencesFixture = new URLSearchParams(location.search).has("glassPreferences");
const calendarInvitesFixture = new URLSearchParams(location.search).has("calendarInvites");
const calendarFixture = new URLSearchParams(location.search).has("calendar") || calendarInvitesFixture;
// these fixtures open the real settings dialog; the rest get a stub named after the dialog
const settingsDialogFixture =
  glassPreferencesFixture || ["ownUsername", "oauthOnly"].some((key) => new URLSearchParams(location.search).has(key));
if (new URLSearchParams(location.search).has("vaultSettings")) {
  Object.assign(user, { guid: "user:test.example:00000000-0000-4000-8000-000000000001" });
  let vault: IUserVault | null = null;
  const writes: IVaultWrite[] = [];
  const fixture = { writes, failRead: false };
  (window as any).vaultHarness = fixture;
  api.vault.get = async () => {
    if (fixture.failRead) throw new Error("Unavailable");
    return { success: true, vault };
  };
  const save = async (input: IVaultWrite) => {
    writes.push(input);
    vault = { ...input, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    return { success: true, vault };
  };
  api.vault.create = save;
  api.vault.update = save;
}
if (new URLSearchParams(location.search).has("settingsNavigation")) {
  api.auth.listSignIns = async () => ({ success: true, signIns: [] });
  // ?settingsPhones: two phones registered for push, counted on the Mobile tab
  const phones = new URLSearchParams(location.search).has("settingsPhones")
    ? [
        {
          deviceId: "pixel",
          platform: "android",
          applicationId: "chat.refract",
          name: "Pixel 8",
          enabled: true,
          updatedAt: "2026-10-30T09:00:00.000Z",
        },
        {
          deviceId: "iphone",
          platform: "ios",
          applicationId: "chat.refract",
          name: null,
          enabled: false,
          updatedAt: "2026-10-29T09:00:00.000Z",
        },
      ]
    : [];
  Object.assign(api.notifications, { getDevices: async () => ({ devices: phones }) });
}
// ?desktopSettings: a desktop bridge with only its updates, so Settings offers the Desktop App
// section while the rest of the shell still renders as the web app
if (new URLSearchParams(location.search).has("desktopSettings")) {
  (window as any).electronAPI = {
    getUpdateStatus: async () => ({ appVersion: "1.0.0", status: { state: "idle", checkedAt: null } }),
    onUpdateStatus: () => () => {},
  };
}
// ?desktopHotkeys: the desktop app's bridge for hotkeys, so Settings offers the Hotkeys tab and
// the call's controls run from the keys bound to them. What the page asks the app to listen for
// is kept, and `desktopHotkey` is the app reporting a press made while its window was elsewhere.
// It answers with the controls it hears everywhere: not one on Pause, a key its hook cannot watch,
// and none with &noInputHook, a system that refuses the hook
const desktopHotkeysFixture = new URLSearchParams(location.search).has("desktopHotkeys");
const hotkeyCalls: unknown[] = [];
let reportDesktopHotkey: ((action: string) => void) | null = null;
if (desktopHotkeysFixture) {
  (window as any).electronAPI = {
    isElectron: true,
    platform: "win32",
    minimizeWindow() {},
    maximizeWindow() {},
    closeWindow() {},
    focusWindow() {},
    setHotkeys: async (hotkeys: { action: string; binding: { code?: string } }[]) => {
      hotkeyCalls.push(hotkeys);
      if (new URLSearchParams(location.search).has("noInputHook")) return [];
      return hotkeys.filter((hotkey) => hotkey.binding.code !== "Pause").map((hotkey) => hotkey.action);
    },
    onHotkey: (callback: (action: string) => void) => {
      reportDesktopHotkey = callback;
      return () => {
        if (reportDesktopHotkey === callback) reportDesktopHotkey = null;
      };
    },
  };
}
// ?desktopPopOuts: the desktop app's bridge for pop-out windows, as a build whose pop-outs come
// without the system's title bar gives it. Every window may open, and what a window's own title
// bar asks of the app is kept
const popOutCalls: unknown[][] = [];
if (new URLSearchParams(location.search).has("desktopPopOuts")) {
  (window as any).electronAPI = {
    allowPopOut: async () => true,
    controlPopOut: (name: string, action: string) => void popOutCalls.push([name, action]),
  };
}
const FixturePreferencesProvider = serverFavouritesFixture || glassPreferencesFixture ? PreferencesProvider : Fragment;
if (serverFavouritesFixture || glassPreferencesFixture) {
  const storageKey = glassPreferencesFixture ? "glass-preferences-saved" : "server-favourites-saved";
  Object.assign(user, { preferences: JSON.parse(sessionStorage.getItem(storageKey) ?? "null") });
  api.user.updateUserPreferences = async (preferences) => {
    sessionStorage.setItem(storageKey, JSON.stringify(preferences));
    return { preferences } as any;
  };
}
const people = [
  { ...user, guid: "owner", displayName: "Owner", instanceRole: "ADMIN" },
  { id: 2, guid: "alice", username: "alice", displayName: "Alice", activeStatus: "online" },
  { id: 3, guid: "nora", username: "nora", displayName: "Nora", activeStatus: "online" },
  { id: 4, guid: "bob", username: "bob", displayName: "Bob", activeStatus: "offline" },
];
if (new URLSearchParams(location.search).has("mobilePresence")) {
  Object.assign(people[1], { mobilePlatform: "android" });
  Object.assign(people[3], { activeStatus: "online", mobilePlatform: "ios" });
}
const longDockNamesFixture = new URLSearchParams(location.search).has("longDockNames");
if (longDockNamesFixture) people[1].displayName = "AliceWithAnExtremelyLongUnbrokenDisplayName";
/** the API names people by GUID; calls are recorded by id, as the specs read them */
const idOfGuid = (guid: string): number =>
  people.find((person) => person.guid === guid)?.id ?? (guid === user.guid ? user.id : Number.NaN);
// People asking to be friends, and one asked: sent at different times and
// listed by the server in no particular order, as it does.
const friendRequestsFixture = new URLSearchParams(location.search).has("friendRequests");
if (friendRequestsFixture)
  people.push(
    { id: 5, guid: "quinn", username: "quinn", displayName: "Quinn", activeStatus: "online" },
    { id: 6, guid: "rae", username: "rae", displayName: "Rae", activeStatus: "idle" },
    { id: 7, guid: "sam", username: "sam", displayName: "Sam", activeStatus: "offline" },
    { id: 8, guid: "tess", username: "tess", displayName: "Tess", activeStatus: "online" },
  );
// requests carry the person without their status, as the server sends them
const requestPerson = (id: number) => {
  const { activeStatus: _status, ...person } = people.find((item) => item.id === id)!;
  return person;
};
const sentAgo = (ms: number) => new Date(Date.now() - ms).toISOString();
const friendRequest = (id: number, initiatorId: number, recipientId: number, createdAt: string) => ({
  id,
  initiatorId,
  recipientId,
  status: "PENDING",
  user: requestPerson(initiatorId === 1 ? recipientId : initiatorId),
  createdAt,
  updatedAt: createdAt,
});
const friendIds = [2, 4];
const incomingFriendRequests = friendRequestsFixture
  ? [
      friendRequest(501, 5, 1, sentAgo(2 * 24 * 60 * 60_000)),
      friendRequest(502, 6, 1, sentAgo(5 * 60_000)),
      friendRequest(503, 3, 1, sentAgo(60 * 60_000)),
    ]
  : [];
const outgoingFriendRequests = friendRequestsFixture ? [friendRequest(504, 1, 7, sentAgo(24 * 60 * 60_000))] : [];
const friendRequestCalls: [string, number][] = [];
let failNextFriendRequest = false;
const answerFriendRequest = (kind: string, friendshipId: number, requests: typeof incomingFriendRequests) => {
  friendRequestCalls.push([kind, friendshipId]);
  if (failNextFriendRequest) {
    failNextFriendRequest = false;
    throw { code: "internal_server_error", message: "The request could not be answered." };
  }
  return requests.splice(
    requests.findIndex((request) => request.id === friendshipId),
    1,
  )[0];
};
if (new URLSearchParams(location.search).has("userDrag")) {
  for (const person of people) {
    Object.assign(person, {
      icon: {
        url:
          "data:image/svg+xml," +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#98aa66"/></svg>',
          ),
        extension: "svg",
      },
    });
  }
}
const voiceMoves: number[][] = [];
const channel = (id: number, serverId: number | null, name: string | null, ids = [1, 2], extra = {}) => ({
  id,
  guid: `channel-${id}`,
  serverId,
  name,
  type: serverId ? "SERVER_TEXT" : "PRIVATE",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  members: ids.map((userId) => ({ userId, role: "MEMBER", user: people.find((person) => person.id === userId) })),
  ...extra,
});
const channels = [
  channel(10, 1, "general"),
  channel(11, 1, "The sofa", [1, 2], { type: "SERVER_VOICE" }),
  channel(20, 2, "projects"),
  channel(30, null, null, [1, 2], { lastMessageAt: new Date(3000).toISOString() }),
  channel(31, null, null, [1, 3], { lastMessageAt: new Date(1000).toISOString() }),
  channel(32, null, "Weekend crew", [1, 2, 3], { lastMessageAt: new Date(2000).toISOString() }),
];
const voiceSidebarFixture = new URLSearchParams(location.search).has("voiceSidebar");
const federatedVoiceObserverFixture = new URLSearchParams(location.search).has("federatedVoiceObserver");
if (voiceSidebarFixture) channels.push(channel(12, 1, "Quiet corner", [1, 3], { type: "SERVER_VOICE" }));
// An icon to show in the dock, and a second text channel to come back to
const serverIconFixture = new URLSearchParams(location.search).has("serverIcon");
if (serverIconFixture) channels.push(channel(13, 1, "art-room"));
// Categories in the first server: general in none, then Hangout (the sofa,
// quiet corner) and Studio (art-room)
const categories: { id: number; serverId: number; name: string; position: number }[] = [];
if (new URLSearchParams(location.search).has("categories")) {
  categories.push(
    { id: 50, serverId: 1, name: "Hangout", position: 0 },
    { id: 51, serverId: 1, name: "Studio", position: 1 },
  );
  const place = { 10: [null, 0], 11: [50, 0], 12: [50, 1], 13: [51, 0] } as Record<number, [number | null, number]>;
  for (const item of channels)
    if (place[item.id]) Object.assign(item, { categoryId: place[item.id][0], position: place[item.id][1] });
}
const liveUser = (id: number, changes: Record<string, unknown> = {}) => {
  const person = people.find((person) => person.id === id)!;
  return {
    id,
    guid: person.guid,
    username: person.username,
    isMuted: id === 4,
    isDeaf: false,
    streams: [
      { streamType: "audio", streamData: {} },
      ...(id === 2 ? [{ streamType: "screen", streamData: {} }] : []),
      ...(id === 4 ? [{ streamType: "webcam", streamData: {} }] : []),
    ],
    ...changes,
  };
};
const liveChannel = (channelId: number, ids: number[]) => ({
  channelId,
  channelGuid: `channel-${channelId}`,
  serverId: channels.find((channel) => channel.id === channelId)?.serverId,
  users: ids.map((id) => liveUser(id)),
  typing: [],
  lastUpdated: Date.now(),
});
const liveChannels = voiceSidebarFixture ? [liveChannel(11, [2, 4]), liveChannel(12, [3])] : [];
const servers = ["Sound & Signal", "Game On"].map((name, index) => ({
  id: index + 1,
  guid: `server-${index + 1}`,
  name: longDockNamesFixture ? `${name} with an extremely long server name` : name,
  // the signed-in user (id 1) owns both unless `otherOwner` hands them to someone else
  createdBy: new URLSearchParams(location.search).has("otherOwner") ? 2 : 1,
  icon:
    serverIconFixture && index === 0
      ? {
          url:
            "data:image/svg+xml," +
            encodeURIComponent(
              '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#5f8fd6"/></svg>',
            ),
          extension: "svg",
        }
      : null,
  banner: null,
  config: calendarFixture ? JSON.stringify({ calendarsEnabled: true }) : null,
  description: "A place for friends",
  members: people.map((person) => ({ userId: person.id, user: person, roles: [] })),
}));
if (federatedVoiceObserverFixture) {
  Object.assign(servers[0], { guid: "server-remote@voice.example.test", instance: "voice.example.test" });
  for (const item of channels.filter((item) => item.serverId === servers[0].id))
    Object.assign(item, { guid: `channel-${item.id}@voice.example.test`, instance: "voice.example.test" });
}
const message = (id: number, channelId: number, content = `Message ${id}`) => ({
  id,
  channelId,
  createdBy: 2,
  author: people[1],
  content,
  createdAt: id * 1000,
  updatedAt: id * 1000,
  attachments: [],
  reactions: [],
});
// the message a link in Alice's conversation points to, in another server
const mention = message(999, 20, "Owner, come look at the new design");
const linkedMessageGuid = `message:${location.host}:3f8a2b1c-0d4e-4f5a-9b6c-7d8e9f0a1b2c`;
const aroundCalls: number[][] = [];
const sentMessages: { channelId: number; content: string }[] = [];
const visibilityCalls: [string, number][] = [];
const conversationHidingFixture = new URLSearchParams(location.search).has("conversationHiding");
let failNextConversationHide = false;
if (conversationHidingFixture) {
  const hidden: Record<number, string> = JSON.parse(sessionStorage.getItem("hidden-conversation-fixture") ?? "{}");
  for (const item of channels) Object.assign(item, { hiddenAt: hidden[item.id] ?? null });
}
const saveConversationVisibility = (channelId: number, hiddenAt: string | null) => {
  if (!conversationHidingFixture) return;
  Object.assign(channels.find((item) => item.id === channelId)!, { hiddenAt });
  const hidden = JSON.parse(sessionStorage.getItem("hidden-conversation-fixture") ?? "{}");
  hidden[channelId] = hiddenAt;
  sessionStorage.setItem("hidden-conversation-fixture", JSON.stringify(hidden));
};
const memberCalls: [string, number, number[]][] = [];
const privateLeaveCalls: { channelId: number; userId: number; deleteIfLast: boolean }[] = [];
// a call's activity, as the API keeps it
const chess = {
  id: 1,
  name: "Chess",
  url: "https://chess.example.test/play",
  description: "Two players, one board",
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};
let activitySession: any = null;
const activityCalls: unknown[][] = [];
let failNextActivityStart = false;
const announceActivity = (session: any) => {
  activitySession = session;
  deliver(SocketEventType.ACTIVITY_SESSION_UPDATED, { channelId: session?.channelId ?? 11, session });
};
const layoutCalls: {
  serverId: number;
  channels: { id: number; categoryId: number | null; position: number }[];
  categories: { id: number; position: number }[];
}[] = [];
const deferredMessageChannels = new Set<number>();
const pendingMessageLoads = new Map<number, () => void>();
const deferredServerChannels = new Set<number>();
const pendingServerChannelLoads = new Map<number, (() => void)[]>();
const histories = new Map(channels.map((item) => [item.id, [message(item.id * 100, item.id)]]));
// ?messageLink: Alice shares a link to a message in Game On's #projects
if (new URLSearchParams(location.search).has("messageLink"))
  histories
    .get(30)!
    .push(message(3001, 30, `Look at ${location.origin}/message/${encodeURIComponent(linkedMessageGuid)}`));
const searchMock = createSearchMock(histories, channels);
Object.assign(api.search, { messages: searchMock.messages });
const details = () => ({ usersCanCreateServers: true, activities: true });
const approvalFixture = new URLSearchParams(location.search).has("approvals");
const makeApplicants = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: 100 + index,
    guid: `applicant-${index + 1}`,
    username: `applicant-${index + 1}`,
    instanceRole: "NEW" as IUserInstanceRole,
    createdAt: new Date(0).toISOString(),
    activeStatus: "offline",
  }));
let applicants = makeApplicants(approvalFixture ? 2 : 0);
let approvalRequests = 0;
let failNextApprovalRequest = false;
let deferNextApprovalRequest = false;
let releaseApprovalRequest: (() => void) | null = null;
const roleUpdates: { userId: number; role: string }[] = [];
const approvalControl = {
  requests: () => approvalRequests,
  setCount: (count: number) => {
    applicants = makeApplicants(count);
  },
  failNext: () => {
    failNextApprovalRequest = true;
  },
  deferNext: () => {
    deferNextApprovalRequest = true;
  },
  isDeferred: () => releaseApprovalRequest !== null,
  release: () => {
    releaseApprovalRequest?.();
    releaseApprovalRequest = null;
  },
  role: setAuthInstanceRole,
  roleUpdates,
};

Object.assign(api.instance, { getLocalDetails: async () => ({ instanceDetails: details() }) });
Object.assign(api.admin, {
  getPendingUsers: async () => {
    approvalRequests++;
    if (failNextApprovalRequest) {
      failNextApprovalRequest = false;
      throw new Error("Simulated approval refresh failure");
    }
    const users = applicants.filter((person) => person.instanceRole === "NEW").map((person) => ({ ...person }));
    if (deferNextApprovalRequest) {
      deferNextApprovalRequest = false;
      await new Promise<void>((resolve) => {
        releaseApprovalRequest = resolve;
      });
    }
    return { users };
  },
  getAdminStats: async () => ({
    stats: {
      totalUsers: people.length + applicants.length,
      totalServers: servers.length,
      totalChannels: channels.length,
      pendingApprovals: applicants.filter((person) => person.instanceRole === "NEW").length,
    },
  }),
  getAdminUsers: async () => ({ users: [...people, ...applicants] }),
  getAdminServers: async () => ({ servers }),
  // no other instances, unless the federation fixture below says otherwise
  getFederation: async () => ({
    enabled: false,
    domain: null,
    keyFingerprint: null,
    approvalRequired: false,
    allowedInstances: [],
    blockedInstances: [],
    setAside: 0,
    instances: [],
  }),
  // Keep the unrelated analytics panel loading until the test selects Approval.
  getAnalytics: async () => new Promise(() => {}),
  updateUserRole: async (userGuid: string, role: IUserInstanceRole) => {
    const person = applicants.find((item) => item.guid === userGuid)!;
    roleUpdates.push({ userId: person.id, role });
    person.instanceRole = role;
    return { user: { ...person } };
  },
});
const adminUsersControl = installAdminUsersFixture();
const adminInstancesControl = installAdminInstancesFixture();
const instanceConfigControl = installInstanceConfigFixture();
Object.assign(api.emoji, { listEmojis: async () => ({ packs: [] }) });
Object.assign(api.peer, { getPeerSettings: async () => ({ peerSettings: [] }) });
// a user in no servers, whose dock keeps Settings
const noServersFixture = new URLSearchParams(location.search).has("noServers");
Object.assign(api.server, {
  getUserServers: async () => ({ servers: noServersFixture ? [] : servers }),
  getServerChannels: async (id: number) => {
    if (deferredServerChannels.has(id))
      await new Promise<void>((resolve) => {
        pendingServerChannelLoads.set(id, [...(pendingServerChannelLoads.get(id) ?? []), resolve]);
      });
    return {
      channels: channels.filter((item) => item.serverId === id),
      categories: categories.filter((item) => item.serverId === id),
    };
  },
});
const calendarSeen: number[] = [];
const invitationCalls: { method: string; args: unknown[] }[] = [];
let invitationRecords: any[] = [];
let failInvitationResponse = false;
if (calendarFixture) {
  const today = new Date();
  const event = {
    id: 901,
    serverId: 1,
    createdBy: 1,
    name: "Raid planning",
    banner: null,
    startsAt: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 18).toISOString(),
    endsAt: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 19).toISOString(),
    allDay: false,
    description: "Plan the next raid together.",
    location: null,
    channelId: 10,
    attendeeIds: [1, 2],
    createdAt: today.toISOString(),
    updatedAt: today.toISOString(),
  };
  Object.assign(api.calendar, {
    list: async () => ({ success: true, events: [event] }),
    get: async () => ({ success: true, event }),
    unread: async () => ({
      success: true,
      count: calendarSeen.includes(event.id) ? 0 : 1,
      eventIds: calendarSeen.includes(event.id) ? [] : [event.id],
    }),
    markSeen: async (_serverId: number, eventId: number) => {
      calendarSeen.push(eventId);
      return { success: true, count: 0, eventIds: [] };
    },
  });
  if (calendarInvitesFixture) {
    invitationRecords = [
      {
        id: 801,
        event,
        serverName: "Sound & Signal",
        invitedBy: 2,
        status: "pending",
        readAt: null,
        createdAt: today.toISOString(),
        updatedAt: today.toISOString(),
      },
      {
        id: 802,
        event: { ...event, id: 902, name: "Weekend games" },
        serverName: "Sound & Signal",
        invitedBy: 2,
        status: "pending",
        readAt: null,
        createdAt: today.toISOString(),
        updatedAt: today.toISOString(),
      },
    ];
    Object.assign(api.calendar, {
      invitations: async () => {
        invitationCalls.push({ method: "list", args: [] });
        return {
          success: true,
          invitations: invitationRecords.map((item) => ({ ...item })),
          unreadCount: invitationRecords.filter((item) => !item.readAt).length,
        };
      },
      respondToInvitation: async (id: number, status: string) => {
        invitationCalls.push({ method: "respond", args: [id, status] });
        if (failInvitationResponse) throw { code: "invalid_parameters", message: "Invitation response refused" };
        const invitation = invitationRecords.find((item) => item.id === id)!;
        Object.assign(invitation, { status, readAt: new Date().toISOString() });
        invitation.event.attendeeResponses = { ...invitation.event.attendeeResponses, 1: status };
        return { success: true, invitation: { ...invitation } };
      },
      markInvitationRead: async (id: number) => {
        invitationCalls.push({ method: "read", args: [id] });
        invitationRecords.find((item) => item.id === id)!.readAt = new Date().toISOString();
        return { success: true };
      },
      markInvitationsRead: async () => {
        invitationCalls.push({ method: "readAll", args: [] });
        invitationRecords.forEach((item) => {
          item.readAt = new Date().toISOString();
        });
        return { success: true };
      },
    });
  }
}
Object.assign(api.channel, {
  getPrivateChannels: async () => ({
    channels: channels.filter((item) => item.serverId === null && item.members.some((member) => member.userId === 1)),
  }),
  getChannelMembers: async () => ({ members: people }),
  hidePrivateChannel: async (channelId: number) => {
    visibilityCalls.push(["hide", channelId]);
    if (failNextConversationHide) {
      failNextConversationHide = false;
      throw { code: "internal_server_error" };
    }
    const hiddenAt = new Date().toISOString();
    saveConversationVisibility(channelId, hiddenAt);
    return { hiddenAt, clearedAt: null };
  },
  showPrivateChannel: async (channelId: number) => {
    visibilityCalls.push(["show", channelId]);
    saveConversationVisibility(channelId, null);
    return { hiddenAt: null, clearedAt: null };
  },
  updateLayout: async (
    serverId: number,
    params: {
      channels?: { id: number; categoryId: number | null; position: number }[];
      categories?: { id: number; position: number }[];
    },
  ) => {
    layoutCalls.push({ serverId, channels: params.channels ?? [], categories: params.categories ?? [] });
    for (const placement of params.channels ?? [])
      Object.assign(channels.find((item) => item.id === placement.id)!, placement);
    for (const placement of params.categories ?? [])
      Object.assign(categories.find((item) => item.id === placement.id)!, placement);
    return {
      channels: channels.filter((item) => item.serverId === serverId),
      categories: categories.filter((item) => item.serverId === serverId),
    };
  },
  addPrivateChannelMembers: async (channelId: number, { userGuids }: { userGuids: string[] }) => {
    const userIds = userGuids.map(idOfGuid);
    memberCalls.push(["add", channelId, userIds]);
    const conversation = channels.find((item) => item.id === channelId)!;
    const updated = channel(channelId, null, conversation.name, [
      ...conversation.members.map((m) => m.userId),
      ...userIds,
    ]);
    Object.assign(conversation, { members: updated.members });
    return { channel: updated };
  },
  removePrivateChannelMember: async (channelId: number, userGuid: string, { deleteIfLast = false } = {}) => {
    const userId = idOfGuid(userGuid);
    privateLeaveCalls.push({ channelId, userId, deleteIfLast });
    const index = channels.findIndex((item) => item.id === channelId);
    const conversation = channels[index];
    if (conversation.members.length === 1 && !deleteIfLast) throw { code: "last_channel_member" };
    memberCalls.push(["remove", channelId, [userId]]);
    if (conversation.members.length === 1) {
      channels.splice(index, 1);
      histories.delete(channelId);
    } else {
      channels[index] = { ...conversation, members: conversation.members.filter((member) => member.userId !== userId) };
    }
    deliver(SocketEventType.VOICE_DISCONNECTED, { channelId });
  },
  createPrivateChannel: async ({ userGuids }: { userGuids: string[] }) => {
    const created = channel(33, null, null, [1, ...userGuids.map(idOfGuid)]);
    channels.push(created);
    histories.set(33, [message(3300, 33)]);
    return { channel: created };
  },
});
Object.assign(api.activity, {
  list: async () => ({ activities: [chess] }),
  getSession: async (channelId: number) => ({
    session: activitySession?.channelId === channelId ? activitySession : null,
  }),
  start: async (channelId: number, activityId: number) => {
    activityCalls.push(["start", channelId, activityId]);
    if (failNextActivityStart) {
      failNextActivityStart = false;
      throw { code: "internal_server_error", message: "This activity could not be started." };
    }
    activitySession = { id: "session-1", channelId, activity: chess, startedBy: 1, startedAt: 0, participantIds: [1] };
    return { session: activitySession };
  },
  join: async (channelId: number) => {
    activityCalls.push(["join", channelId]);
    activitySession = { ...activitySession, participantIds: [...activitySession.participantIds, 1] };
    return { session: activitySession };
  },
  leave: async (channelId: number) => {
    activityCalls.push(["leave", channelId]);
    const participantIds = activitySession.participantIds.filter((id: number) => id !== 1);
    activitySession = participantIds.length ? { ...activitySession, participantIds } : null;
    return { session: activitySession };
  },
  end: async (channelId: number) => {
    activityCalls.push(["end", channelId]);
    activitySession = null;
    return { session: null };
  },
});
const statusCalls: unknown[] = [];
const ownUsernameCalls: unknown[] = [];
let ownUsernameError: string | null = null;
let ownUsernameRefreshes = 0;
const ownUsernameControl = {
  calls: ownUsernameCalls,
  refreshes: () => ownUsernameRefreshes,
  failNext: (message: string) => {
    ownUsernameError = message;
  },
};
if (new URLSearchParams(location.search).has("ownUsername")) {
  let savedUser = { ...user };
  api.user.updateUserProfile = async (params) => {
    ownUsernameCalls.push(params);
    if (ownUsernameError) {
      const message = ownUsernameError;
      ownUsernameError = null;
      throw { code: "invalid_parameters", message };
    }
    savedUser = { ...savedUser, username: params.username ?? savedUser.username };
    return { success: true, user: { ...savedUser } } as any;
  };
  api.auth.getCurrentUser = async () => {
    ownUsernameRefreshes++;
    return { success: true, user: { ...savedUser } } as any;
  };
}
// account deletion records what the page sent; failNext makes the next attempt refused, as the server would
const deleteAccountCalls: unknown[] = [];
let deleteAccountError: string | null = null;
const deleteAccountControl = {
  calls: deleteAccountCalls,
  failNext: (message: string) => {
    deleteAccountError = message;
  },
};
api.user.deleteAccount = async (currentPassword?: string) => {
  deleteAccountCalls.push({ currentPassword: currentPassword ?? null });
  if (deleteAccountError) {
    const message = deleteAccountError;
    deleteAccountError = null;
    throw { code: "unauthorized", message };
  }
  return { success: true } as any;
};
let savedStatus = { activeStatus: "online", statusMessage: null as string | null, statusEmoji: null as string | null };
Object.assign(api.user, {
  // the server tells the user's own devices, as it does
  updateStatus: async (params: {
    activeStatus: string;
    statusMessage?: string | null;
    statusEmoji?: string | null;
  }) => {
    statusCalls.push(params);
    savedStatus = {
      activeStatus: params.activeStatus,
      statusMessage: params.statusMessage === undefined ? savedStatus.statusMessage : params.statusMessage,
      statusEmoji: params.statusEmoji === undefined ? savedStatus.statusEmoji : params.statusEmoji,
    };
    deliver(SocketEventType.USER_STATUS, { userId: 1, ...savedStatus, timestamp: Date.now() });
    return { success: true, userId: 1, message: "", ...savedStatus };
  },
  getUserProfile: async (id: number) => ({ user: [...people, ...applicants].find((person) => person.id === id) }),
});
Object.assign(api.friends, {
  getFriends: async () => ({
    friendships: friendIds.map((id) => ({ id, user: people.find((person) => person.id === id), status: "ACCEPTED" })),
  }),
  getIncomingFriendRequests: async () => ({ requests: [...incomingFriendRequests] }),
  getOutgoingFriendRequests: async () => ({ requests: [...outgoingFriendRequests] }),
  getBlockedUsers: async () => ({ blocked: [] }),
  acceptFriendRequest: async (friendshipId: number) => {
    const request = answerFriendRequest("accept", friendshipId, incomingFriendRequests);
    friendIds.push(request.initiatorId);
    // the server tells both sides, this one included
    deliver(SocketEventType.FRIEND_ACCEPT, {
      friendshipId,
      friend: people.find((person) => person.id === request.initiatorId),
    });
    return { friendship: { ...request, status: "ACCEPTED" } };
  },
  rejectFriendRequest: async (friendshipId: number) => {
    answerFriendRequest("reject", friendshipId, incomingFriendRequests);
    return {};
  },
  removeFriendship: async (friendshipId: number) => {
    answerFriendRequest("remove", friendshipId, outgoingFriendRequests);
    return {};
  },
});
Object.assign(api.role, {
  listServerRoles: async () => ({ roles: [] }),
  getChannelRoleOverrides: async () => ({ overrides: [] }),
});
Object.assign(api.live, {
  moveMember: async (sourceChannelId: number, channelId: number, userGuid: string) => {
    voiceMoves.push([sourceChannelId, channelId, idOfGuid(userGuid)]);
    return { success: true };
  },
  getServerLiveData: async (serverId: number) => ({
    channels: liveChannels.filter((channel) => channel.serverId === serverId),
  }),
  getServersLiveData: async () => ({ channels: liveChannels }),
  getPrivateLiveData: async () => ({ channels: [] }),
  getChannelLiveData: async (channelId: number) => ({
    channels: liveChannels.filter((channel) => channel.channelId === channelId),
  }),
});
Object.assign(api.notifications, {
  getSettings: async () => ({ servers: [], channels: [] }),
});
const alertBadgesFixture = new URLSearchParams(location.search).has("alertBadges");
const alertBadgeCounts: Record<number, number> = alertBadgesFixture ? { 13: 1, 20: 1, 30: 1, 31: 1 } : {};
const alertMentionCounts: Record<number, number> = new URLSearchParams(location.search).has("mentionBadges")
  ? { 20: 1 }
  : {};
const serverUnreadTimes: Record<number, number> = { 13: 1000, 20: 2000 };
let nextServerNotificationMessageId = 90000;
const markReadCalls: number[] = [];
const markServerReadCalls: number[] = [];
let deferUnreadSummary = false;
let releaseUnreadSummary: (() => void) | null = null;
const deferredReadChannels = new Set<number>();
const pendingReadLoads = new Map<number, () => void>();
const markFixtureRead = async (channelId: number) => {
  markReadCalls.push(channelId);
  if (deferredReadChannels.delete(channelId))
    await new Promise<void>((resolve) => pendingReadLoads.set(channelId, resolve));
  if (alertBadgesFixture) {
    alertBadgeCounts[channelId] = 0;
    alertMentionCounts[channelId] = 0;
  }
  return {
    channelRead: { channelId, lastReadAt: new Date().toISOString(), unreadCount: 0, mentionCount: 0 },
  };
};
Object.assign(api.read, {
  getChannelUnreadCounts: async () => {
    const summary = {
      unreadCounts: { ...alertBadgeCounts },
      serverUnreadCounts: alertBadgesFixture ? { 1: alertBadgeCounts[13], 2: alertBadgeCounts[20] } : {},
      mentionCounts: { ...alertMentionCounts },
      serverMentionCounts: alertBadgesFixture ? { 2: alertMentionCounts[20] ?? 0 } : {},
      unreadServerSources: channels
        .filter((channel) => channel.serverId && (alertBadgeCounts[channel.id] ?? 0) > 0)
        .map((channel) => ({
          channelId: channel.id,
          serverId: channel.serverId!,
          lastMessageAt: new Date(serverUnreadTimes[channel.id] ?? 0).toISOString(),
          lastMessageId: channel.id * 100,
        })),
    };
    if (deferUnreadSummary) {
      deferUnreadSummary = false;
      await new Promise<void>((resolve) => (releaseUnreadSummary = resolve));
    }
    if (new URLSearchParams(location.search).has("slowUnread"))
      await new Promise<void>((resolve) => setTimeout(resolve, 900));
    return summary;
  },
  getReadState: async (channelId: number) => ({
    channelRead: {
      lastReadAt: new Date(0).toISOString(),
      unreadCount: new URLSearchParams(location.search).has("delayedRead") ? (alertBadgeCounts[channelId] ?? 0) : 0,
      mentionCount: new URLSearchParams(location.search).has("delayedRead") ? (alertMentionCounts[channelId] ?? 0) : 0,
    },
  }),
  updateReadPosition: markFixtureRead,
  markAllAsRead: markFixtureRead,
  markServerAsRead: async (serverId: number) => {
    markServerReadCalls.push(serverId);
    const channelIds = channels.filter((channel) => channel.serverId === serverId).map((channel) => channel.id);
    for (const channelId of channelIds) await markFixtureRead(channelId);
    return { channelIds };
  },
});
Object.assign(api.message, {
  sendMessage: async (input: { channelId: number; content: string }) => {
    const { channelId } = input;
    sentMessages.push({ channelId, content: input.content });
    const sent = { ...message(50000 + sentMessages.length, channelId, input.content), createdBy: 1, author: people[0] };
    histories.set(channelId, [...(histories.get(channelId) ?? []), sent]);
    deliver(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: sent });
    return { message: sent };
  },
  getChannelMessages: async (id: number) => {
    const items = [...(histories.get(id) ?? [])];
    if (deferredMessageChannels.delete(id)) await new Promise<void>((resolve) => pendingMessageLoads.set(id, resolve));
    return { items };
  },
  getChannelPins: async () => ({ pins: [] }),
  searchChannel: searchMock.searchChannel,
  getMessagesAround: async (id: number, messageId: number) => {
    aroundCalls.push([id, messageId]);
    return { items: [mention] };
  },
  locateMessage: async (guid: string) => {
    if (guid !== linkedMessageGuid) throw { code: "not_found", message: "Message not found." };
    return { success: true, messageId: mention.id, channelId: mention.channelId, serverId: 2 };
  },
});
livekitState.isConnected = !federatedVoiceObserverFixture;
const privateStreamCallId = Number(new URLSearchParams(location.search).get("privateCall"));
if (privateStreamCallId) streamControl.connect(privateStreamCallId);
if (new URLSearchParams(location.search).has("cameraFocus")) {
  streamControl.screens(false);
  cameraFixture.publish = (enabled) => streamControl.cameras(enabled ? ["local"] : []);
}

function Conversation() {
  const data = useMovedData();
  const currentUser = useCurrentUser();
  const [showMembers, setShowMembers] = useState(new URLSearchParams(location.search).has("userDrag"));
  const channel = data.currentChannel!;
  return (
    <ChannelView
      channelId={channel.id}
      channelName={channel.name || getPrivateChannelDisplayName(channel, currentUser?.id)}
      channelType={channel.type}
      showMembers={showMembers}
      onToggleMembers={() => setShowMembers((value) => !value)}
    />
  );
}

function Harness() {
  const data = useMovedData();
  const { pendingApprovalCount } = usePendingApprovals();
  const openConversation = useOpenConversation();
  const [dialog, setDialog] = useState<string | null>(null);
  const [, refreshVoiceFixture] = useState(0);
  (window as any).shellHarness = {
    // the app's own instance, for specs that read it; a built fixture has no /src to import from
    callBarAnchor,
    calendarSeen,
    invitationCalls,
    invitations: () => invitationRecords,
    failInvitationResponse: (fail: boolean) => {
      failInvitationResponse = fail;
    },
    invitationArrives: (silent = false) => {
      const original = invitationRecords[0];
      invitationRecords.push({
        ...original,
        id: 803,
        event: { ...original.event, id: 903, name: "New live invitation" },
        status: "pending",
        readAt: null,
      });
      if (!silent) deliver(SocketEventType.CALENDAR_INVITATIONS_UPDATED, { invitationId: 803 });
    },
    ready: !data.isLoadingInitialData,
    approvals: approvalControl,
    adminUsers: adminUsersControl,
    adminInstances: adminInstancesControl,
    instanceConfig: instanceConfigControl,
    pendingApprovalCount,
    selectedChannelId: data.selectedChannelId,
    openUserSettings,
    selectedServerId: data.selectedServerId,
    markReadCalls,
    markServerReadCalls,
    deferRead: (channelId: number) => deferredReadChannels.add(channelId),
    pendingReadLoads: () => [...pendingReadLoads.keys()],
    releaseRead: (channelId: number) => {
      pendingReadLoads.get(channelId)?.();
      pendingReadLoads.delete(channelId);
    },
    unreadFixtureCounts: () => ({ ...alertBadgeCounts }),
    refreshUnread: data.refreshUnreadCounts,
    pendingUnreadSummary: () => releaseUnreadSummary !== null,
    deferUnreadSummary: () => {
      deferUnreadSummary = true;
      void data.refreshUnreadCounts();
    },
    releaseUnreadSummary: () => {
      releaseUnreadSummary?.();
      releaseUnreadSummary = null;
    },
    setUnread: async (channelId: number, count: number, mentions = 0, at?: number) => {
      alertBadgeCounts[channelId] = count;
      alertMentionCounts[channelId] = mentions;
      if (at !== undefined) serverUnreadTimes[channelId] = at;
      await data.refreshUnreadCounts();
    },
    notifyServer: (channelId: number, at: number) => {
      alertBadgeCounts[channelId] = (alertBadgeCounts[channelId] ?? 0) + 1;
      serverUnreadTimes[channelId] = at;
      const channel = channels.find((item) => item.id === channelId)!;
      deliver(SocketEventType.CHANNEL_MESSAGE_ADDED, {
        message: {
          ...message(++nextServerNotificationMessageId, channelId),
          serverId: channel.serverId,
          createdAt: at,
          updatedAt: at,
        },
      });
    },
    readOnAnotherDevice: (channelId: number) => {
      alertBadgeCounts[channelId] = 0;
      alertMentionCounts[channelId] = 0;
      deliver(SocketEventType.CHANNEL_READ_STATE_UPDATED, {
        channelId,
        userId: 1,
        unreadCount: 0,
        mentionCount: 0,
        lastReadAt: new Date().toISOString(),
      });
    },
    pendingJumpMessageId: data.pendingJumpMessageId,
    aroundCalls,
    searchRequests: searchMock.requests,
    sentMessages,
    visibilityCalls,
    failNextConversationHide: () => {
      failNextConversationHide = true;
    },
    friendRequestCalls,
    failNextFriendRequest: () => {
      failNextFriendRequest = true;
    },
    /** someone asks to be friends while the app is open */
    requestFriendship: (userId: number) => {
      const request = friendRequest(600 + userId, userId, 1, new Date().toISOString());
      incomingFriendRequests.push(request);
      deliver(SocketEventType.FRIEND_REQUEST, { friendshipId: request.id, initiator: request.user });
    },
    layoutCalls,
    memberCalls,
    privateLeaveCalls,
    privateChannelMembers: (channelId: number) =>
      channels.find((item) => item.id === channelId)?.members.map((member) => member.userId) ?? null,
    changePrivateMembers: (channelId: number, ids: number[], notify = false) => {
      const index = channels.findIndex((item) => item.id === channelId);
      const previous = channels[index];
      channels[index] = { ...previous, members: channel(channelId, null, previous.name, ids).members };
      if (notify) {
        previous.members
          .filter((member) => !ids.includes(member.userId))
          .forEach((member) => deliver(SocketEventType.CHANNEL_MEMBER_LEFT, { channelId, userId: member.userId }));
      }
    },
    activityCalls,
    disconnectCall: () => {
      livekitState.isConnected = false;
      refreshVoiceFixture((value) => value + 1);
    },
    voiceConnection: () => ({ isConnected: livekitState.isConnected, joins: [...voiceJoins] }),
    failNextActivityStart: () => {
      failNextActivityStart = true;
    },
    statusCalls,
    camera: cameraFixture,
    ownUsername: ownUsernameControl,
    deleteAccount: deleteAccountControl,
    socketEmits,
    socketAnswers,
    announceActivity,
    stream: streamControl,
    viewStream: async (channelId: number, identity: string) => {
      if (await openConversation(channelId, undefined, { preserveSplit: true }))
        streamControl.request(channelId, identity);
    },
    hostStream: (channelId: number) => {
      streamControl.localShare(true);
      callContentFocus.request(channelId, { kind: "screen", identity: "local" });
    },
    select: (channelId: number, serverId: number | null = null) => {
      data.selectServer(serverId);
      data.selectChannel(channelId);
    },
    // while this client's socket was down: who the server now lists, announced to nobody (null: the call ended)
    missedVoiceUsers: (channelId: number, ids: number[] | null) => {
      const index = liveChannels.findIndex((channel) => channel.channelId === channelId);
      if (index !== -1) liveChannels.splice(index, 1);
      if (ids) liveChannels.push(liveChannel(channelId, ids));
    },
    replaceVoiceUsers: (channelId: number, ids: number[], event = SocketEventType.CHANNEL_LIVE_UPDATED) => {
      const next = liveChannel(channelId, ids);
      const index = liveChannels.findIndex((channel) => channel.channelId === channelId);
      if (index === -1) liveChannels.push(next);
      else liveChannels[index] = next;
      deliver(event, { channelId, channelLive: next });
    },
    removeVoiceUser: (channelId: number, userId: number) => {
      const cached = liveChannels.find((channel) => channel.channelId === channelId);
      if (cached) cached.users = cached.users.filter((user) => user.id !== userId);
      // A missing/expired server snapshot must remove only the departed user.
      deliver(SocketEventType.CHANNEL_PARTICIPANT_LEFT, { channelId, userId });
    },
    voiceUserState: (channelId: number, userId: number, changes: Record<string, unknown>) => {
      const cached = liveChannels.find((channel) => channel.channelId === channelId)!;
      cached.users = cached.users.map((user) => (user.id === userId ? liveUser(userId, changes) : user));
      deliver(SocketEventType.CHANNEL_LIVE_UPDATED, { channelId, channelLive: { ...cached } });
    },
    finishVoiceRoom: (channelId: number) => {
      const index = liveChannels.findIndex((channel) => channel.channelId === channelId);
      if (index !== -1) liveChannels.splice(index, 1);
      deliver(SocketEventType.CHANNEL_ROOM_FINISHED, { channelId });
    },
    setConnectedParticipants: (participants: { id: number; [key: string]: unknown }[]) => {
      livekitState.participants = participants.map(({ id, ...changes }) => {
        const person = people.find((person) => person.id === id)!;
        return {
          sid: `voice-${id}`,
          identity: person.guid,
          name: person.username,
          isLocal: id === 1,
          isSpeaking: false,
          isMicrophoneEnabled: true,
          hasCamera: false,
          hasScreenShare: false,
          ...changes,
        };
      });
      refreshVoiceFixture((value) => value + 1);
    },
    deferMessages: (channelId: number) => deferredMessageChannels.add(channelId),
    reloadMessages: (channelId: number) => void messageStore.reload(channelId, { keepShown: true }),
    releaseMessages: (channelId: number) => {
      pendingMessageLoads.get(channelId)?.();
      pendingMessageLoads.delete(channelId);
    },
    pendingMessageLoads: () => [...pendingMessageLoads.keys()],
    deferServerChannels: (serverId: number) => deferredServerChannels.add(serverId),
    releaseServerChannels: (serverId: number) => {
      deferredServerChannels.delete(serverId);
      pendingServerChannelLoads.get(serverId)?.forEach((resolve) => resolve());
      pendingServerChannelLoads.delete(serverId);
    },
    pendingServerChannelLoads: () => [...pendingServerChannelLoads.keys()],
    emit: deliver,
    voiceLeaves,
    audioSettingsUpdates,
    hotkeyCalls,
    popOutCalls,
    desktopHotkey: (action: string) => reportDesktopHotkey?.(action),
    voiceMoves,
    refreshSettings: () => deliver(SocketEventType.INSTANCE_SETTINGS_CHANGED, {}),
    reconnect: () => deliver("connect", {}),
    // sent while this client's socket was down: in the history, never delivered
    storeWithoutSocket: (id: number, channelId: number, content: string) =>
      histories.set(channelId, [...(histories.get(channelId) ?? []), message(id, channelId, content)]),
    incoming: (channelId: number) => {
      saveConversationVisibility(channelId, null);
      deliver(SocketEventType.CHANNEL_MESSAGE_ADDED, {
        message: { ...message(40000, channelId), createdBy: 3, author: people[2] },
      });
    },
  };
  return (
    <>
      <VoiceMoveBridge />
      {desktopHotkeysFixture && <HotkeysBridge />}
      <ModernShell
        voiceServerId={
          new URLSearchParams(location.search).has("voice") && !new URLSearchParams(location.search).has("privateCall")
            ? 1
            : null
        }
        selectChannel={data.selectChannel}
        openSettings={() => setDialog("Config")}
        openInstanceManage={() => setDialog("Instance settings")}
        createServer={() => setDialog("Create server")}
        joinServer={() => setDialog("Join server")}
        renderConversation={() => (data.currentChannel ? <Conversation /> : <p>Choose a channel</p>)}
      />
      <ActivityHost />
      {/* as App mounts it: only the desktop app pops things out */}
      {canPopOut() && <PopOutHost />}
      {new URLSearchParams(location.search).has("floating") && <FloatingStreamPlayer />}
      {settingsDialogFixture && dialog === "Config" ? (
        <SettingsDialog open onOpenChange={(open) => !open && setDialog(null)} />
      ) : (approvalFixture || adminUsersControl || adminInstancesControl || instanceConfigControl) &&
        dialog === "Instance settings" ? (
        <InstanceManageDialog open onOpenChange={(open) => !open && setDialog(null)} />
      ) : (
        dialog && (
          <dialog
            open
            aria-label={dialog}
            style={{
              position: "fixed",
              inset: "10%",
              zIndex: 500,
              maxHeight: "80vh",
              overflow: "auto",
              background: "var(--background)",
              color: "var(--foreground)",
              padding: 24,
              border: "1px solid var(--border)",
            }}>
            <button onClick={() => setDialog(null)}>Close settings</button>
            <h2>{dialog}</h2>
          </dialog>
        )
      )}
      <Toaster />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <NotificationSettingsProvider>
      <DataBootstrap>
        <FixturePreferencesProvider>
          <ThemeProvider>
            <Harness />
          </ThemeProvider>
        </FixturePreferencesProvider>
      </DataBootstrap>
    </NotificationSettingsProvider>
  </MemoryRouter>,
);
