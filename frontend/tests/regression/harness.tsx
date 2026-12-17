import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { Toaster } from "../../src/components/ui/sonner";
import { ThemeProvider } from "../../src/contexts/ThemeContext";
import {
  api,
  areChannelNotificationsEnabled,
  AVATAR_SHAPES,
  channelPermissions,
  isChannelMuted,
  isMentionFor,
  serializePermissions,
  serverPermissions,
  SocketEventType,
  type IMedia,
} from "@refract-chat/sdk";
import { DataBootstrap } from "../../src/components/DataBootstrap";
import { useAccountActions } from "../../src/hooks/useAccountActions";
import { useCurrentUser } from "../../src/hooks/useCurrentUser";
import { useDisplayName } from "../../src/hooks/useDisplayName";
import { useInstanceConfig } from "../../src/hooks/useInstanceConfig";
import { usePeerSettings } from "../../src/hooks/usePeerSettings";
import { useServerMembers, useUserLookup } from "../../src/hooks/useUsers";
import { useServerRoles, useServers } from "../../src/hooks/useServers";
import { serverActions as serverStoreActions } from "../../src/lib/serverActions";
import { friendActions } from "../../src/lib/friendActions";
import { channelActions } from "../../src/lib/channelActions";
import { conversationActions } from "../../src/lib/conversationActions";
import { useConversations } from "../../src/hooks/useConversations";
import { useServerLayout } from "../../src/hooks/useChannels";
import { NotificationSettingsProvider } from "../../src/contexts/NotificationSettingsContext";
import { ShellContext, type ShellContextValue } from "../../src/components/shell/ShellContext";
import { ShellServers } from "../../src/components/shell/ShellPages";
import { ChannelLists } from "../../src/components/shell/ChannelLists";
import { ServerSettingsHost } from "../../src/components/ServerSettingsDialog";
import { ServerActionDialogs } from "../../src/components/ServerActionDialogs";
import { MessageNotificationsBridge } from "../../src/components/MessageNotificationsBridge";
import { setSplitHandler } from "../../src/lib/shell";
import { VoiceAfkBridge } from "../../src/components/VoiceAfkBridge";
import { VoiceStateBridge } from "../../src/components/VoiceStateBridge";
import { IncomingCallBridge } from "../../src/components/IncomingCallBridge";
import { UrgentMessageBridge } from "../../src/components/UrgentMessageBridge";
import { DesktopBadgeBridge } from "../../src/components/DesktopBadgeBridge";
import { appAudio } from "../../src/lib/audio";
import {
  audioSettingsUpdates,
  deliver,
  finishVoiceJoin,
  livekitState,
  notifyVoiceState,
  setAuthInstanceRole,
  setSocketConnected,
  streamRequests,
  user,
  voiceJoins,
  voiceLeaves,
} from "./contexts";
import { VoiceMoveBridge } from "../../src/components/VoiceMoveBridge";
import {
  LivekitProvider as RealLivekitProvider,
  useLivekit as useRealLivekit,
} from "../../src/contexts/LivekitContext.tsx?actual";
import { useVoiceSelection } from "../../src/hooks/useVoiceSelection";
import { MessageInput } from "../../src/components/MessageInput";
import { MessageContent } from "../../src/components/MessageContent";
import { UserMenu } from "../../src/components/UserMenu";
import { UserAvatar } from "../../src/components/UserAvatar";
import { PersonTile } from "../../src/components/stage/PeopleRow";
import { DisconnectReason, Room, RoomEvent, Track } from "livekit-client";
import { UnreadBadge } from "../../src/components/UnreadBadge";
import { TextChannelContent } from "../../src/components/TextChannelContent";
import { ChannelView } from "../../src/components/ChannelView";
import { SplitConversation } from "../../src/components/shell/SplitConversation";
import { ModerationDialogs } from "../../src/components/ModerationDialogs";
import { ModerationNoticeBridge } from "../../src/components/ModerationNoticeBridge";
import { channelMemberStore } from "../../src/lib/stores/channelMemberStore";
import { liveChannelStore } from "../../src/lib/stores/liveChannelStore";
import { JoinServerDialog } from "../../src/components/invites/JoinServerDialog";
import { EmojiManager } from "../../src/components/EmojiManager";
import { ProfileSettings } from "../../src/components/settings/ProfileSettings";
import { BadgeManager } from "../../src/components/badges/BadgeManager";
import { BadgeAwardBridge } from "../../src/components/badges/BadgeAwardBridge";
import { createSearchMock } from "./searchMock";
import { useMovedData } from "./movedData";
import { showConversationOnScreen } from "../../src/lib/notifications";
import "./styles.css";
import "../../src/components/shell/shell.css";
import "../../src/components/shell/fusion-sidebar.css";

// Keep optional fixture trees out of unrelated pages' module requests. A failed
// import otherwise prevents every scenario from mounting, even when unused.
// Literal import paths still let Vite pre-scan all their dependencies at startup.
const scenario = new URLSearchParams(location.search);
const [reviewScenario, federationScenario, cssPreferencesScenario, activityScenario] = await Promise.all([
  scenario.has("review") ? import("./review") : null,
  scenario.has("federation") ? import("./federation") : null,
  scenario.has("cssPreferences") ? import("./css-preferences") : null,
  scenario.has("activity") ? import("./activity-probe") : null,
]);
const ReviewProbe = reviewScenario?.ReviewProbe;
const FederationProbe = federationScenario?.FederationProbe;
const CssPreferencesFixture = cssPreferencesScenario?.CssPreferencesFixture;
const ActivityProbe = activityScenario?.ActivityProbe;
const activityControl = activityScenario?.activityControl;

const peers = [user, { id: 2, username: "peer", guid: "peer" }, { id: 3, username: "other", guid: "other" }];
/** the API names people by GUID; calls are recorded by id, as the specs read them */
const idOfGuid = (guid: string): number =>
  (peers as { id: number; guid?: string }[]).find((peer) => peer.guid === guid)?.id ?? Number.NaN;
if (scenario.has("channelMembers")) {
  Object.assign(peers[1], { activeStatus: "offline" });
  Object.assign(peers[2], { activeStatus: "online" });
}
// `?bot` adds a server bot, which can't be befriended or messaged directly;
// `?botProfileSettings` shows that bot's profile settings, as its manager edits them
const botProfileSettings = new URLSearchParams(location.search).has("botProfileSettings");
if (new URLSearchParams(location.search).has("bot") || botProfileSettings)
  peers.push({ id: 4, username: "Release_bot", guid: "bot", displayName: "Release bot", isBot: true } as any);
// A disconnected participant still exercises VideoTrack's attachment lifecycle.
const previewCamera = {
  participant: new Room().localParticipant,
  source: Track.Source.Camera,
  publication: { trackSid: "camera-preview", source: Track.Source.Camera, kind: Track.Kind.Video },
} as any;
const channel = (id: number, serverId: number | null, ids = [1, 2]) => ({
  id,
  serverId,
  name: `channel-${id}`,
  type: serverId ? "SERVER_TEXT" : "PRIVATE",
  permissions: new URLSearchParams(location.search).has("channelLayout")
    ? serializePermissions(channelPermissions.view_channel)
    : undefined,
  members: ids.map((userId) => ({ userId, role: "MEMBER", user: peers.find((peer) => peer.id === userId) })),
});
const channels = [channel(10, 1), channel(20, 2), channel(21, 2), channel(30, null), channel(31, null, [1, 3])];
if (scenario.has("channelMembers")) Object.assign(channels[3], channel(30, null, [1, 2, 3]));
const memberLists: Record<number, typeof peers> = scenario.has("channelMembers")
  ? { 10: peers.filter((peer) => peer.id !== 3), 20: peers.filter((peer) => peer.id !== 2), 21: [peers[0]] }
  : {};
const memberCalls: number[] = [];
const memberCompletions: number[] = [];
const delayedMemberLoads = new Set<number>();
const failedMemberLoads = new Set<number>();
const pendingMemberLoads = new Map<number, () => void>();
if (new URLSearchParams(location.search).has("streamJoin")) {
  channels.push({ ...channel(22, 2), type: "SERVER_VOICE" });
}
if (new URLSearchParams(location.search).has("voice"))
  channels.push(
    ...[11, 12].map((id) => ({ ...channel(id, 1), type: "SERVER_VOICE", ...(id === 12 ? { userLimit: 4 } : {}) })),
  );
// `?categories`: server 1 holds channel-10 in no category, then Lobby
// (channel-15, a voice channel, and channel-14) and Projects (channel-13)
const categories: { id: number; serverId: number; name: string; position: number }[] = [];
if (new URLSearchParams(location.search).has("categories")) {
  categories.push(
    { id: 70, serverId: 1, name: "Lobby", position: 0 },
    { id: 71, serverId: 1, name: "Projects", position: 1 },
  );
  channels.push(
    { ...channel(13, 1), categoryId: 71, position: 0 } as any,
    { ...channel(14, 1), categoryId: 70, position: 1 } as any,
    { ...channel(15, 1), type: "SERVER_VOICE", categoryId: 70, position: 0 } as any,
  );
  Object.assign(channels[0], { categoryId: null, position: 0 });
}
const layoutCalls: unknown[] = [];
let pauseLayoutSaves = false;
const pendingLayoutSaves: Array<(fail: boolean) => void> = [];
let delayedLayoutLoadServer: number | null = null;
let releaseLayoutLoad: (() => void) | undefined;
const savedLayout = (serverId: number) =>
  structuredClone({
    channels: channels.filter((item) => item.serverId === serverId),
    categories: categories.filter((item) => item.serverId === serverId),
  });
const voiceMoves: number[][] = [];
const afkRequests: { channelId: number; isAfk: boolean }[] = [];
const voiceStateRequests: { channelId: number; isMuted: boolean; isDeaf: boolean; participantSid: string }[] = [];
let failNextVoiceState = false;
const rtcRequests: { channelId: number; resolve: (value: any) => void }[] = [];
const rtcReleaseRequests: number[] = [];
const message = (id: number, channelId: number, createdBy = 2, mentionUserIds?: number[]) => ({
  mentionUserIds,
  mentionDirectUserIds: mentionUserIds,
  id,
  channelId,
  createdBy,
  content: `message-${id}`,
  createdAt: id * 1000,
  updatedAt: id * 1000,
  author: peers.find((peer) => peer.id === createdBy),
});
const histories = new Map(
  channels.map((item) => [item.id, [message(item.id * 100, item.id), message(item.id * 100 + 1, item.id)]]),
);
const searchMock = createSearchMock(histories, channels);
Object.assign(api.search, { messages: searchMock.messages });
const settings: Record<number, any> = {};
const notificationSettings = { servers: [] as any[], channels: [] as any[] };
const incoming: ReturnType<typeof message>[] = [];
const historyCalls: number[] = [];
const deletedMessages: number[] = [];
const profileMessages: any[] = [];
// channels buzzed; like the server, a second buzz in the same channel is still cooling down
const buzzRequests: number[] = [];
const pollRequests: unknown[][] = [];
// ?splitToasts: a shell is there to open a conversation beside the one on screen, as the app's
// is; what it is asked to open is kept. Without it there is none, and no toast offers to
const splitRequests: number[] = [];
if (new URLSearchParams(location.search).has("splitToasts")) {
  setSplitHandler((channelId) => splitRequests.push(channelId));
}
// ?desktop: the page runs as if in the desktop app, whose window and badge calls are kept
const desktopCalls: unknown[][] = [];
if (new URLSearchParams(location.search).has("desktop")) {
  (window as any).electronAPI = {
    isElectron: true,
    platform: "win32",
    minimizeWindow() {},
    maximizeWindow() {},
    closeWindow() {},
    focusWindow: () => desktopCalls.push(["focus"]),
    setBadgeCounts: (unread: number, mentions: number) => desktopCalls.push(["badge", unread, mentions]),
    flashWindow: () => desktopCalls.push(["flash"]),
  };
}
const pendingSends: { resolve: () => void; reject: (error: Error) => void }[] = [];
// messages our instance holds for a channel on an instance that can't be reached: `enabled` has
// the next sends held rather than stored, as the server does for a client that asks
const heldSends = { enabled: false, items: [] as any[], discarded: [] as string[], named: 0 };
// the ids of messages the server has pinned
const pinned: number[] = [];
const moderationCalls: unknown[][] = [];
const acknowledgedNotices: number[] = [];
// a notice waiting from before this visit, e.g. a ban sent while signed out
const pendingNotices = new URLSearchParams(location.search).has("notice")
  ? [
      {
        id: 7,
        action: "ban",
        serverId: 3,
        serverName: "Old haunt",
        channelName: null,
        message: "spamming invites",
        expiresAt: null,
        createdAt: new Date(0).toISOString(),
      },
    ]
  : [];
const sounds: string[] = [];
const notifications: FakeNotification[] = [];
const delayed = new Map<number, { resolve: () => void; reject: (reason: Error) => void }>();
let delayHistory = false;
let delayOlderHistory = false;
let releaseOlderHistory: (() => void) | null = null;
const delayedAttachments = new Map<string, (blob: Blob) => void>();
let releasePeerSettings: () => void;
const peerSettingsReady = new URLSearchParams(location.search).has("delayPeers")
  ? new Promise<void>((resolve) => {
      releasePeerSettings = resolve;
    })
  : Promise.resolve();

class FakeNotification extends EventTarget {
  static permission = "granted";
  closed = false;
  onclick?: () => void;
  constructor(public title: string) {
    super();
    notifications.push(this);
  }
  close() {
    this.closed = true;
    this.dispatchEvent(new Event("close"));
  }
}
Object.defineProperty(window, "Notification", { value: FakeNotification });
document.hasFocus = () => false;
appAudio.play = (sound) => {
  sounds.push(sound);
  return 0;
};

// Like the server, nothing the viewer sent themselves waits to be read, nor anything from someone
// they muted. Counting their own would put a "New" divider above the list on the next refresh of
// the counts (750 ms after a channel opens), moving every row under a test that is hovering one.
const fromSomeoneHeard = (item: { createdBy: number }) => item.createdBy !== 1 && !settings[item.createdBy]?.isMuted;
const count = (channelId: number) =>
  incoming.filter(
    (item) =>
      item.channelId === channelId &&
      fromSomeoneHeard(item) &&
      (!item.mentionUserIds || item.mentionUserIds.includes(1)),
  ).length;
const settingsForChannel = (channelId: number) => {
  const serverId = channels.find((item) => item.id === channelId)?.serverId;
  return {
    server: notificationSettings.servers.find((item) => item.serverId === serverId),
    channel: notificationSettings.channels.find((item) => item.channelId === channelId),
  };
};
const mentionCount = (channelId: number) => {
  const setting = settingsForChannel(channelId);
  if (!areChannelNotificationsEnabled(setting.server, setting.channel)) return 0;
  return incoming.filter(
    (item) => item.channelId === channelId && fromSomeoneHeard(item) && isMentionFor(item, 1, setting.server),
  ).length;
};
const serverUnreadCount = (serverId: number) =>
  channels
    .filter((item) => item.serverId === serverId)
    .reduce((total, item) => {
      const setting = settingsForChannel(item.id);
      return total + (isChannelMuted(setting.server, setting.channel) ? 0 : count(item.id));
    }, 0);
// Replace only external boundaries. The stores, DataBootstrap, toast rendering
// and the desktop notification helper are the production implementations.
const gifsEnabled = new URLSearchParams(location.search).has("gifs");
Object.assign(api.instance, {
  getLocalDetails: async () => {
    if (activityControl) return activityControl.instanceDetails();
    return {
      instanceDetails: {
        gifs: {
          enabled: gifsEnabled,
          provider: gifsEnabled ? "klipy" : null,
          origins: {},
        },
      },
    };
  },
});
if (new URLSearchParams(location.search).has("activity")) {
  api.setBaseURL("/api/v1");
  api.setToken("activity-regression-session");
}
// a stand-in provider: every GIF is a tiny inline image, so nothing leaves the page
const gifSearches: string[] = [];
const gifPixel = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const fakeGif = (id: string) => ({
  provider: "klipy",
  id,
  title: `${id} gif`,
  token: `<gif:klipy/ii/test/${id}.gif:356x200>`,
  width: 356,
  height: 200,
  previewUrl: gifPixel,
  previewWidth: 200,
  previewHeight: 112,
});
Object.assign(api.gifs, {
  trending: async () => ({ results: [fakeGif("trend1"), fakeGif("trend2")], nextOffset: null }),
  search: async (query: string) => {
    gifSearches.push(query);
    return { results: [fakeGif(`${query}1`), fakeGif(`${query}2`)], nextOffset: null };
  },
});
if (new URLSearchParams(location.search).has("emojiImport")) {
  api.setBaseURL("/api/v1");
  api.setToken("emoji-regression-session");
} else {
  Object.assign(api.emoji, {
    listEmojis: async () => ({
      packs: scenario.has("emojiPacks")
        ? [
            {
              id: 1,
              name: "Test pack",
              slug: "test-pack",
              emojis: [{ id: 1, name: "grinning_custom", media: { url: gifPixel } }],
            },
          ]
        : [],
    }),
  });
}
const peerWrites: { peerId: number; changes: Record<string, unknown> }[] = [];
let failNextPeerWrite = false;
let delayNextPeerWrite: "success" | "failure" | null = null;
let finishPeerWrite: (() => void) | undefined;
Object.assign(api.peer, {
  getPeerSettings: async () => {
    await peerSettingsReady;
    return { peerSettings: Object.values(settings) };
  },
  updatePeerSetting: async (id: number, changes: any) => {
    peerWrites.push({ peerId: id, changes });
    const delayed = delayNextPeerWrite;
    delayNextPeerWrite = null;
    if (delayed === "failure") {
      await new Promise<void>((resolve) => (finishPeerWrite = resolve));
      throw new Error("Peer setting save failed");
    }
    if (failNextPeerWrite) {
      failNextPeerWrite = false;
      throw new Error("Peer setting save failed");
    }
    settings[id] = { peerId: id, maskedStatus: null, volumePercent: null, ...settings[id], ...changes };
    const peerSetting = settings[id];
    // Capture what the server stored before a later write; delay only this response.
    if (delayed === "success") await new Promise<void>((resolve) => (finishPeerWrite = resolve));
    return { peerSetting }; // deliberately no socket echo
  },
});
// server 1 is owned by this user; server 2 by the peer, where this user is a plain member
// `?bot&botServer=2` lists the bot in server 2, where this user is a plain member, or
// with `botCreator=me|other` a member with Create bots who did, or didn't, create it
const botServerId = Number(new URLSearchParams(location.search).get("botServer") ?? 1);
const botCreator = new URLSearchParams(location.search).get("botCreator");
const serverOwners: Record<number, number> = {
  1: 1,
  2: new URLSearchParams(location.search).has("server") || botServerId === 2 ? 2 : 1,
};
const serverActions: unknown[][] = [];
let delayNextServerSave = false;
let finishServerSave: ((fail: boolean) => void) | undefined;
Object.assign(api.notifications, {
  getSettings: async () => notificationSettings,
  // like the server, a change is laid over what was already set
  updateServerSetting: async (serverId: number, changes: any) => {
    serverActions.push(["server-setting", serverId, changes]);
    const previous = notificationSettings.servers.find((item) => item.serverId === serverId) ?? {
      serverId,
      muted: false,
      mutedUntil: null,
      level: "all",
      suppressEveryone: false,
      suppressRoles: false,
    };
    const { muteDurationSeconds, ...rest } = changes;
    const setting = { ...previous, ...rest };
    if (changes.muted !== undefined) {
      setting.mutedUntil = muteDurationSeconds ? new Date(Date.now() + muteDurationSeconds * 1000).toISOString() : null;
    }
    notificationSettings.servers = [
      ...notificationSettings.servers.filter((item) => item.serverId !== serverId),
      setting,
    ];
    return { setting };
  },
  updateChannelSetting: async (channelId: number, changes: any) => {
    serverActions.push(["channel-setting", channelId, changes]);
    const serverId = channels.find((item) => item.id === channelId)?.serverId ?? 0;
    const previous = notificationSettings.channels.find((item) => item.channelId === channelId) ?? {
      channelId,
      serverId,
      muted: false,
      mutedUntil: null,
      level: null,
    };
    const { muteDurationSeconds, ...rest } = changes;
    const setting = { ...previous, ...rest };
    if (changes.muted !== undefined) {
      setting.mutedUntil = muteDurationSeconds ? new Date(Date.now() + muteDurationSeconds * 1000).toISOString() : null;
    }
    notificationSettings.channels = [
      ...notificationSettings.channels.filter((item) => item.channelId !== channelId),
      setting,
    ];
    return { setting };
  },
});
Object.assign(api.server, {
  updateServer: async (serverId: number, updates: any) => {
    serverActions.push(["update", serverId, updates]);
    if (delayNextServerSave) {
      delayNextServerSave = false;
      await new Promise<void>((resolve, reject) => {
        finishServerSave = (fail) => (fail ? reject(new Error("Server save failed")) : resolve());
      });
    }
    const existing = control.data.servers.find((item: any) => item.id === serverId);
    const { afkTimeoutSeconds, welcomeChannelId, calendarsEnabled, ...details } = updates;
    return {
      server: {
        ...existing,
        ...details,
        config: JSON.stringify({
          ...JSON.parse(existing.config || "{}"),
          ...(afkTimeoutSeconds === undefined ? {} : { afkTimeoutSeconds }),
          ...(welcomeChannelId === undefined ? {} : { welcomeChannelId }),
          ...(calendarsEnabled === undefined ? {} : { calendarsEnabled }),
        }),
      },
    };
  },
  getUserServers: async () => ({
    servers: [1, 2].map((id) => ({
      id,
      name: `Server ${id}`,
      createdBy: serverOwners[id],
      instance: new URLSearchParams(location.search).get("serverInstance"),
      members: peers.map((user) => ({
        userId: user.id,
        user,
        roles:
          botCreator && id === botServerId && user.id === 1
            ? [
                {
                  id: 9,
                  name: "Bot makers",
                  position: 1,
                  serverPermissionMask: serializePermissions(serverPermissions.create_bots),
                },
              ]
            : [],
      })),
    })),
  }),
  leaveServer: async (serverId: number) => {
    serverActions.push(["leave", serverId]);
    return { success: true };
  },
  deleteServer: async (serverId: number) => {
    serverActions.push(["delete", serverId]);
    return { success: true };
  },
  getServerChannels: async (id: number) => {
    const snapshot = savedLayout(id);
    if (delayedLayoutLoadServer === id) {
      delayedLayoutLoadServer = null;
      await new Promise<void>((resolve) => (releaseLayoutLoad = resolve));
    }
    return snapshot;
  },
  transferOwnership: async (serverId: number, userGuid: string) => {
    const userId = idOfGuid(userGuid);
    serverActions.push(["transfer", serverId, userId]);
    serverOwners[serverId] = userId;
    return { success: true };
  },
  setNickname: async (serverId: number, userGuid: string, nickname: string | null) => {
    const userId = idOfGuid(userGuid);
    serverActions.push(["nickname", serverId, userId, nickname]);
    return { member: { serverId, userId, nickname } };
  },
  listInviteLinks: async () => ({ links: [...inviteLinks] }),
  createInviteLink: async (serverId: number, params: any) => {
    serverActions.push(["create-link", serverId, params]);
    const link = {
      code: `code${inviteLinks.length + 1}`,
      serverId,
      createdBy: user,
      expiresAt: params.expiresInSeconds ? new Date(Date.now() + params.expiresInSeconds * 1000).toISOString() : null,
      maxUses: params.maxUses,
      uses: 0,
      createdAt: new Date().toISOString(),
    };
    inviteLinks.unshift(link);
    return { link };
  },
  revokeInviteLink: async (serverId: number, code: string) => {
    serverActions.push(["revoke-link", serverId, code]);
    inviteLinks.splice(
      inviteLinks.findIndex((link) => link.code === code),
      1,
    );
    return { success: true };
  },
  getAuditLog: async (serverId: number, params: any) => {
    serverActions.push(["audit", serverId, params]);
    const entries = auditEntries.filter((entry) => !params.action || entry.action === params.action);
    return { entries, hasMore: false };
  },
  getInviteLink: async (code: string) => ({
    invite: {
      code,
      server: {
        id: 2,
        name: "Server 2",
        description: "Where the peer hangs out",
        icon: null,
        banner: null,
        memberCount: 3,
      },
      inviter: peers[1],
      expiresAt: null,
      isMember: false,
    },
  }),
  joinWithInviteLink: async (code: string) => {
    serverActions.push(["join-link", code]);
    return { serverId: 2, alreadyMember: false };
  },
});
const inviteLinks: any[] = [];
const auditEntries = [
  {
    id: 2,
    serverId: 1,
    action: "member_ban",
    actor: user,
    targetType: "user",
    targetId: 3,
    targetName: "other",
    details: {
      reason: "spamming",
      durationSeconds: 86400,
      expiresAt: new Date(86400_000).toISOString(),
      hiddenMessages: 3,
    },
    createdAt: new Date(0).toISOString(),
  },
  {
    id: 1,
    serverId: 1,
    action: "role_update",
    actor: user,
    targetType: "role",
    targetId: 5,
    targetName: "Moderators",
    details: { permissionsAdded: ["ban_members"], name: { from: "Mods", to: "Moderators" } },
    createdAt: new Date(0).toISOString(),
  },
];
Object.assign(api.channel, {
  getPrivateChannels: async () => ({
    channels: channels.filter(
      (item) => item.serverId === null && !(scenario.has("failOpenConversation") && item.id === 30),
    ),
  }),
  getChannelMembers: async (channelId: number) => {
    memberCalls.push(channelId);
    const members = structuredClone(memberLists[channelId] ?? peers);
    const fail = failedMemberLoads.has(channelId);
    if (delayedMemberLoads.delete(channelId))
      await new Promise<void>((resolve) => pendingMemberLoads.set(channelId, resolve));
    memberCompletions.push(channelId);
    if (fail) throw { code: "internal_server_error", message: "Could not load channel members" };
    return { members };
  },
  updateLayout: async (serverId: number, params: { channels?: any[]; categories?: any[] }) => {
    layoutCalls.push({ serverId, channels: params.channels ?? [], categories: params.categories ?? [] });
    if (pauseLayoutSaves)
      await new Promise<void>((resolve, reject) =>
        pendingLayoutSaves.push((fail) =>
          fail ? reject({ code: "internal_server_error", message: "Layout save failed" }) : resolve(),
        ),
      );
    for (const placement of params.channels ?? [])
      Object.assign(channels.find((item) => item.id === placement.id)!, placement);
    for (const placement of params.categories ?? [])
      Object.assign(categories.find((item) => item.id === placement.id)!, placement);
    const snapshot = savedLayout(serverId);
    if (pauseLayoutSaves) deliver(SocketEventType.SERVER_CHANNELS_UPDATED, { serverId, ...snapshot });
    return snapshot;
  },
});
if (scenario.has("failOpenConversation")) {
  let attempts = 0;
  api.channel.createPrivateChannel = async () => {
    if (++attempts === 1) throw { code: "internal_server_error", message: "Conversation unavailable. Try again." };
    return { channel: channels.find((item) => item.id === 30)! as any };
  };
}
// full profiles: `?profile=styled` gives the peer a styled profile, `?profile=hostile`
// CSS that tries to escape it; otherwise everyone's profile is empty
const profileVariant = new URLSearchParams(location.search).get("profile");
const profileCss: Record<string, string> = {
  styled:
    ".profile-display-name { color: rgb(1, 2, 3); } .profile-avatar { animation: pulse 2s infinite; } @keyframes pulse { 50% { opacity: 0.5; } }",
  hostile: [
    // cover the whole window, above everything, and hide the page
    ".profile-banner { position: fixed; inset: 0; z-index: 2147483647; background: rgb(255, 0, 0); }",
    ".profile::after { content: ''; position: fixed; inset: 0; z-index: 2147483647; }",
    "body { display: none; }",
    // dropped: these reach outside the profile or load things
    ":root { --background: rgb(255, 0, 0); }",
    ".profile-avatar { background-image: url(https://evil.test/pixel.png); }",
    "~ div { display: none; }",
  ].join(" "),
};
const profileRequests: number[] = [];
const badgesSeen: number[] = [];
const ownBadge = (overrides: Record<string, unknown>) => ({
  badgeId: 1,
  serverId: 0,
  serverName: null,
  name: "Badge",
  description: null,
  icon: null,
  emoji: "🏅",
  color: "#f1c40f",
  reason: null,
  assignedAt: new Date(0).toISOString(),
  hidden: false,
  auto: true,
  seen: false,
  ...overrides,
});
// `?badges`: the instance badge manager, over this list
const instanceBadges: any[] = [
  {
    id: 80,
    serverId: 0,
    name: "MSN Messenger",
    description: "Nudged someone",
    icon: null,
    emoji: "📟",
    color: null,
    createdBy: null,
    holderCount: 0,
    autoAssign: false,
    autoRule: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  },
];
const badgeUpdates: { badgeId: number; changes: any }[] = [];
Object.assign(api.badges, {
  listInstanceBadges: async () => ({ badges: instanceBadges.map((badge) => ({ ...badge })) }),
  updateBadge: async (badgeId: number, changes: any) => {
    badgeUpdates.push({ badgeId, changes });
    const badge = instanceBadges.find((item) => item.id === badgeId);
    Object.assign(badge, changes);
    return { badge: { ...badge } };
  },
  listHolders: async () => ({ holders: [] }),
});
// `?profileSettings` shows this user's profile settings; their saved profile
// arrives late, as it can on a slow connection
const profileSettings = new URLSearchParams(location.search).has("profileSettings");
if (profileSettings) Object.assign(api.auth, { getCurrentUser: async () => ({ user: { ...user } }) });
let releaseProfile: () => void;
const profileReady = new Promise<void>((resolve) => {
  releaseProfile = resolve;
});
const profileUpdates: unknown[] = [];
const botProfileUpdates: unknown[][] = [];
const botListRequests: number[] = [];
const harnessBot = {
  id: 7,
  serverId: botServerId,
  userId: 4,
  name: "Release bot",
  username: "Release_bot",
  description: null,
  roleIds: [],
  serverPermissionMask: "0",
  channelPermissionMask: "3",
  enabled: true,
  createdBy: botCreator === "other" ? 2 : 1,
  createdAt: 1,
  lastUsedAt: null,
  expiresAt: 2_000_000_000_000,
  status: "active",
  statusReason: null,
  authorizedBy: 1,
  authorizedByName: "user",
  icon: null,
};
Object.assign(api.bots, {
  // like the server: administrators see every bot, a delegated creator only their own
  list: async (serverId: number) => {
    botListRequests.push(serverId);
    return {
      bots: serverId === botServerId && botCreator !== "other" ? [harnessBot] : [],
      limits: { server: { used: 1, max: 50 }, creator: { used: 1, max: 10 } },
      capabilities: { voice: false },
    };
  },
  checkUsername: async (_serverId: number, username: string) => ({ username, available: true }),
  updateProfile: async (serverId: number, botId: number, changes: unknown) => {
    botProfileUpdates.push([serverId, botId, changes]);
    return { bot: { id: botId, serverId, userId: 4, name: "Release bot", username: "Release_bot", icon: null } };
  },
});
Object.assign(api.user, {
  updateUserProfile: async (changes: unknown) => {
    profileUpdates.push(changes);
    if (profileSettings && changes && typeof changes === "object" && "searchVisibility" in changes)
      Object.assign(user, { searchVisibility: changes.searchVisibility });
    return { user };
  },
  // `?unseenBadge`: a badge given while this user was away, not yet shown to them
  getOwnBadges: async () => ({
    badges: new URLSearchParams(location.search).has("unseenBadge")
      ? [ownBadge({ badgeId: 70, name: "Cake", emoji: "🎂", description: "A year on the instance", seen: false })]
      : [],
  }),
  markBadgesSeen: async (badgeIds: number[]) => {
    badgesSeen.push(...badgeIds);
    return {};
  },
  getProfile: async (userGuid: string) => {
    const userId = idOfGuid(userGuid);
    profileRequests.push(userId);
    if (botProfileSettings && userId === 4) {
      return {
        profile: {
          userId,
          user: { ...peers.find((peer) => peer.id === 4), icon: null, banner: null, createdAt: "", updatedAt: "" },
          pronouns: "Ships releases",
          bio: "saved bot bio",
          primaryColor: null,
          accentColor: null,
          background: null,
          customCss: null,
          badges: [],
          mutualServers: [],
          mutualFriends: [],
        },
      };
    }
    if (profileSettings && userId === 1) {
      await profileReady;
      return {
        profile: {
          userId,
          user: { ...user, guid: "user-1", icon: null, banner: null, createdAt: "", updatedAt: "" },
          pronouns: "witty comment here.",
          bio: "saved bio",
          primaryColor: "#112233",
          accentColor: null,
          background: null,
          customCss: ".profile-bio-text { font-style: italic; }",
          badges: [],
          mutualServers: [],
          mutualFriends: [],
        },
      };
    }
    const styled = !!profileVariant && userId === 2;
    const known: { id: number; username: string; guid?: string; displayName?: string | null } = peers.find(
      (peer) => peer.id === userId,
    ) ?? { id: userId, username: `user-${userId}` };
    return {
      profile: {
        userId,
        // the same person the server list has: a fetched profile updates their record everywhere
        // (lib/stores/userStore), so its GUID and name must agree with every other copy
        user: {
          ...known,
          guid: known.guid ?? `user-${userId}`,
          displayName: styled ? "Peer Person" : (known.displayName ?? null),
          avatarShape: styled ? "hexagon" : null,
          icon: null,
          banner: null,
          createdAt: new Date(0).toISOString(),
          updatedAt: new Date(0).toISOString(),
        },
        pronouns: styled ? "I like turtles" : null,
        bio:
          profileVariant === "long" && styled
            ? `${"A longer profile with plenty to read.\n".repeat(60)}End of profile.`
            : styled
              ? "here is a story all about how..."
              : null,
        primaryColor: profileVariant === "call" ? "#ff8020" : null,
        accentColor: profileVariant === "call" ? "#9749ad" : null,
        background: null,
        customCss: styled ? (profileCss[profileVariant!] ?? null) : null,
        badges: styled
          ? [
              {
                badgeId: 1,
                serverId: 0,
                serverName: null,
                name: "Egg hunter",
                description: "Found the hidden egg",
                icon: null,
                emoji: "🥚",
                color: "#f1c40f",
                reason: "First to find it",
                assignedAt: new Date(0).toISOString(),
              },
            ]
          : [],
        mutualServers: styled ? [{ id: 1, name: "Server 1", icon: null, nickname: null }] : [],
        mutualFriends: styled
          ? [
              {
                id: 3,
                guid: "user-3",
                username: "other",
                icon: null,
                banner: null,
                createdAt: new Date(0).toISOString(),
                updatedAt: new Date(0).toISOString(),
              },
            ]
          : [],
      },
    };
  },
});
Object.assign(api.friends, {
  // starting a new conversation needs a friend
  getFriends: async () => ({
    friendships: scenario.has("failOpenConversation") ? [{ id: 1, user: peers[1], status: "ACCEPTED" }] : [],
  }),
  getIncomingFriendRequests: async () => ({ requests: [] }),
  getOutgoingFriendRequests: async () => ({ requests: [] }),
  getBlockedUsers: async () => ({ blocked: [] }),
});
const channelOverrides: any[] = [];
Object.assign(api.role, {
  listServerRoles: async () => ({
    roles: [{ id: 5, name: "Moderators", position: 2 }],
  }),
  getChannelRoleOverrides: async () => ({ overrides: channelOverrides }),
  setChannelRoleOverride: async (serverId: number, channelId: number, roleId: number, allow: any, deny: any) => {
    serverActions.push(["override", serverId, channelId, roleId, allow, deny]);
    return { success: true };
  },
});
const bans = [
  {
    serverId: 1,
    userId: 3,
    user: { id: 3, username: "other", guid: "other" },
    bannedBy: user,
    reason: "spamming",
    note: null,
    noteUpdatedBy: null,
    noteUpdatedAt: null,
    createdAt: new Date(0).toISOString(),
  },
];
Object.assign(api.live, {
  setVoiceState: async (channelId: number, state: { isMuted: boolean; isDeaf: boolean; participantSid: string }) => {
    voiceStateRequests.push({ channelId, ...state });
    if (failNextVoiceState) {
      failNextVoiceState = false;
      throw new Error("Call join is not ready");
    }
    return { success: true, ...state };
  },
  setAfk: async (channelId: number, isAfk: boolean) => {
    afkRequests.push({ channelId, isAfk });
    return { success: true };
  },
  getLivekitToken: (channelId: number) =>
    new Promise((resolve) => {
      rtcRequests.push({ channelId, resolve });
    }),
  releaseTemporaryAccess: async (channelId: number) => {
    rtcReleaseRequests.push(channelId);
    return { success: true };
  },
  moveMember: async (source: number, target: number, userGuid: string) => {
    voiceMoves.push([source, target, idOfGuid(userGuid)]);
    return { success: true };
  },
  getServerLiveData: async () => ({ channels: [] }),
  getServersLiveData: async () => ({ channels: [] }),
  getPrivateLiveData: async () => ({ channels: [] }),
  getChannelLiveData: async () => ({ channels: [] }),
});
Object.assign(api.moderation, {
  getNotices: async () => ({ notices: pendingNotices }),
  acknowledgeNotice: async (id: number) => {
    acknowledgedNotices.push(id);
    return { success: true };
  },
  timeoutMember: async (serverId: number, userGuid: string, ...rest: unknown[]) => {
    moderationCalls.push(["timeout", serverId, idOfGuid(userGuid), ...rest]);
    return { timeoutUntil: new Date(Date.now() + 60_000).toISOString() };
  },
  disconnectFromVoice: async (channelId: number, userGuid: string, ...rest: unknown[]) => {
    moderationCalls.push(["disconnect", channelId, idOfGuid(userGuid), ...rest]);
    return { success: true };
  },
  banMember: async (serverId: number, userGuid: string, ...rest: unknown[]) => {
    moderationCalls.push(["ban", serverId, idOfGuid(userGuid), ...rest]);
    return { success: true };
  },
  listBans: async () => ({ bans }),
  updateBanNote: async (serverId: number, userGuid: string, note: string | null) => {
    const userId = idOfGuid(userGuid);
    moderationCalls.push(["note", serverId, userId, note]);
    return {
      ban: {
        ...bans.find((ban) => ban.userId === userId),
        note,
        noteUpdatedBy: user,
        noteUpdatedAt: new Date().toISOString(),
      },
    };
  },
  unbanMember: async (serverId: number, userGuid: string) => {
    moderationCalls.push(["unban", serverId, idOfGuid(userGuid)]);
    return { success: true };
  },
});
Object.assign(api.read, {
  updateReadPosition: async () => ({}),
  getChannelUnreadCounts: async () => ({
    unreadCounts: Object.fromEntries(channels.map((item) => [item.id, count(item.id)])),
    serverUnreadCounts: { 1: serverUnreadCount(1), 2: serverUnreadCount(2) },
    mentionCounts: Object.fromEntries(channels.map((item) => [item.id, mentionCount(item.id)])),
    serverMentionCounts: { 1: mentionCount(10), 2: mentionCount(20) + mentionCount(21) },
  }),
  markServerAsRead: async (serverId: number) => {
    serverActions.push(["mark-read", serverId]);
    const channelIds = channels.filter((item) => item.serverId === serverId).map((item) => item.id);
    for (let index = incoming.length - 1; index >= 0; index--) {
      if (channelIds.includes(incoming[index].channelId)) incoming.splice(index, 1);
    }
    return { channelIds };
  },
  getReadState: async (id: number) => ({
    channelRead: { lastReadAt: new Date(0).toISOString(), unreadCount: count(id), mentionCount: mentionCount(id) },
  }),
});
Object.assign(api.message, {
  getPendingUrgent: async () => ({ messages: [] }),
  buzz: async (channelId: number) => {
    if (buzzRequests.includes(channelId)) {
      buzzRequests.push(channelId);
      throw { response: { data: { error: { code: "buzz_cooldown", message: "wait 30s before buzzing again" } } } };
    }
    buzzRequests.push(channelId);
    return {};
  },
  searchChannel: searchMock.searchChannel,
  sendMessage: async (params: any) => {
    if (new URLSearchParams(location.search).has("delaySend")) {
      await new Promise<void>((resolve, reject) => pendingSends.push({ resolve, reject }));
    }
    if (heldSends.enabled && params.queueIfUnreachable) {
      const again = heldSends.items.find((item) => item.nonce === params.nonce);
      const queuedAt = Date.now();
      const queued = {
        guid: again?.guid ?? `message:local.example:held-${++heldSends.named}`,
        nonce: params.nonce ?? null,
        channelId: params.channelId,
        content: params.content,
        replyToMessageId: params.replyToMessageId ?? null,
        isUrgent: !!params.urgent,
        mediaIds: params.mediaIds ?? [],
        domain: "remote.example",
        state: "queued",
        queuedAt,
        expiresAt: queuedAt + 4 * 60 * 60 * 1000,
      };
      heldSends.items = [...heldSends.items.filter((item) => item !== again), queued];
      return { queued };
    }
    if (new URLSearchParams(location.search).has("failProfileSend")) throw new Error("Could not send that message.");
    profileMessages.push(params);
    const original = histories.get(params.channelId)?.find((item) => item.id === params.replyToMessageId);
    const sent = {
      ...message(90000, params.channelId, user.id),
      content: params.content,
      replyToMessageId: params.replyToMessageId,
      replyTo: original ? { ...original, author: original.author, hasAttachments: false, unavailable: false } : null,
      isUrgent: params.urgent,
    };
    histories.get(params.channelId)!.push(sent);
    return { message: sent };
  },
  // like the server: answers numbered from 1, tallies counted per person
  createPoll: async (channelId: number, poll: any) => {
    pollRequests.push(["create", channelId, poll]);
    const created: any = {
      ...message(90001, channelId, user.id),
      content: `Poll: ${poll.question}`,
      poll: {
        id: 1,
        messageId: 90001,
        createdBy: user.id,
        question: poll.question,
        options: poll.options.map((text: string, index: number) => ({ id: index + 1, text, votes: 0, me: false })),
        allowMultiple: poll.allowMultiple,
        chartType: poll.chartType,
        endsAt: new Date(Date.now() + poll.durationSeconds * 1000).toISOString(),
        totalVoters: 0,
      },
    };
    histories.get(channelId)!.push(created);
    return { message: created };
  },
  votePoll: async (channelId: number, messageId: number, optionIds: number[]) => {
    pollRequests.push(["vote", channelId, messageId, optionIds]);
    const target: any = histories.get(channelId)!.find((item) => item.id === messageId);
    const hadVoted = target.poll.options.some((option: any) => option.me);
    target.poll = {
      ...target.poll,
      options: target.poll.options.map((option: any) => ({
        ...option,
        votes: option.votes - (option.me ? 1 : 0) + (optionIds.includes(option.id) ? 1 : 0),
        me: optionIds.includes(option.id),
      })),
      totalVoters: target.poll.totalVoters - (hadVoted ? 1 : 0) + (optionIds.length > 0 ? 1 : 0),
    };
    return { poll: target.poll };
  },
  endPoll: async (channelId: number, messageId: number) => {
    pollRequests.push(["end", channelId, messageId]);
    const target: any = histories.get(channelId)!.find((item) => item.id === messageId);
    target.poll = { ...target.poll, endsAt: new Date().toISOString() };
    return { poll: target.poll };
  },
  deleteMessage: async (_channelId: number, messageId: number) => {
    deletedMessages.push(messageId);
    return { success: true };
  },
  // as the server lists them: only the channel's own, each with its message
  getChannelPins: async (channelId: number) => ({
    pins: histories
      .get(channelId)!
      .filter((item) => pinned.includes(item.id))
      .map((item) => ({
        id: item.id,
        channelId,
        messageId: item.id,
        createdBy: user.id,
        pinnedBy: user,
        message: item,
      })),
  }),
  getMessagesAround: async (id: number, messageId: number) => {
    const items = histories.get(id)!;
    if (!new URLSearchParams(location.search).has("scroll")) return { items: items.slice(0, 3) };
    const index = items.findIndex((item) => item.id === messageId);
    return { items: items.slice(Math.max(0, index - 20), index + 21) };
  },
  getChannelMessages: async (id: number, options: any = {}) => {
    historyCalls.push(id);
    // a slow server answers with what it held when the request arrived, so a
    // message emitted while this is delayed is only delivered over the socket
    const snapshot = [...(histories.get(id) ?? [])];
    if (delayHistory && id === 30) await new Promise<void>((resolve, reject) => delayed.set(id, { resolve, reject }));
    if (delayOlderHistory && options.beforeTimestamp) {
      await new Promise<void>((resolve) => {
        releaseOlderHistory = resolve;
      });
    }
    const items = snapshot.sort((a, b) => b.id - a.id);
    const limit = options.limit ?? 100;
    // the server's (createdAt, id) cursors: before pages back from the newest, after forward from the oldest
    const before = (item: any) =>
      item.createdAt < options.beforeTimestamp ||
      (item.createdAt === options.beforeTimestamp && options.beforeId !== undefined && item.id < options.beforeId);
    const after = (item: any) =>
      item.createdAt > options.afterTimestamp ||
      (item.createdAt === options.afterTimestamp && options.afterId !== undefined && item.id > options.afterId);
    if (options.afterTimestamp) return { items: items.filter(after).slice(-limit) };
    if (options.beforeTimestamp) return { items: items.filter(before).slice(0, limit) };
    // with the latest page: what our instance holds for this channel
    const queued = heldSends.items.filter((item) => item.channelId === id);
    return { items: items.slice(0, limit), ...(queued.length ? { queued } : {}) };
  },
  discardQueuedMessage: async (_channelId: number, guid: string) => {
    heldSends.discarded.push(guid);
    heldSends.items = heldSends.items.filter((item) => item.guid !== guid);
    return {};
  },
});

const control = {
  // the app's own instance, for specs that call it; a built fixture has no /src to import from
  showConversationOnScreen,
  directedInviteAnswers: [] as string[],
  directedInviteRefreshes: 0,
  directedInviteFailure: false,
  releaseDirectedInvite: null as (() => void) | null,
  directedInvite(inviteeId = 1, id: number | null = 701, bannerUrl: string | null = null) {
    const invite = {
      id,
      serverId: 72,
      serverName: "Remote lounge",
      serverIcon: null,
      serverBanner: bannerUrl ? ({ id: 9701, url: bannerUrl } as IMedia) : null,
      status: "pending" as const,
      inviterId: 2,
      inviteeId,
    };
    let joined = false;
    const list = api.server.getUserServers.bind(api.server);
    api.server.getUserServers = async () => {
      control.directedInviteRefreshes++;
      const result = await list();
      return joined
        ? { ...result, servers: [...result.servers, { ...result.servers[0], id: 72, name: "Remote lounge" }] }
        : result;
    };
    const answer = async (choice: "accepted" | "declined") => {
      control.directedInviteAnswers.push(choice);
      await new Promise<void>((resolve) => (control.releaseDirectedInvite = resolve));
      if (control.directedInviteFailure)
        throw { code: "federation_instance_unreachable", message: "Remote instance unavailable. Try again." };
      joined = choice === "accepted";
      return { serverId: 72, invite: { ...invite, id: null, status: choice } };
    };
    api.server.acceptInvite = async () => answer("accepted");
    api.server.declineInvite = async () => answer("declined");
    control.emit(3901, 30, 2, undefined, {
      content: "Invited you to join Remote lounge",
      inviteServerId: 72,
      inviteStatus: "pending",
      invite,
    });
  },
  delayNextServerSave() {
    delayNextServerSave = true;
  },
  finishServerSave(fail = false) {
    const finish = finishServerSave;
    finishServerSave = undefined;
    if (!finish) throw new Error("No server save is pending");
    finish(fail);
  },
  peerWrites,
  failNextPeerWrite: () => {
    failNextPeerWrite = true;
  },
  delayNextPeerWrite: (fail = false) => {
    delayNextPeerWrite = fail ? "failure" : "success";
  },
  finishPeerWrite: () => {
    const finish = finishPeerWrite;
    finishPeerWrite = undefined;
    if (!finish) throw new Error("No peer write is pending");
    finish();
  },
  memberCalls,
  memberCompletions,
  setChannelMembers(channelId: number, userIds: number[]) {
    memberLists[channelId] = peers.filter((peer) => userIds.includes(peer.id));
  },
  delayNextMemberLoad(channelId: number) {
    delayedMemberLoads.add(channelId);
  },
  failMemberLoads(channelId: number, fail = true) {
    if (fail) failedMemberLoads.add(channelId);
    else failedMemberLoads.delete(channelId);
  },
  hasPendingMemberLoad(channelId: number) {
    return pendingMemberLoads.has(channelId);
  },
  /** the call in a channel as the app holds it */
  liveChannel(channelId: number) {
    return liveChannelStore.get(channelId);
  },
  /** whether the shared member list for a channel is being, or waiting to be, fetched again */
  isMemberListRefreshing(channelId: number) {
    const entry = channelMemberStore.get(channelId);
    return entry ? entry.stale || entry.loading : null;
  },
  finishMemberLoad(channelId: number) {
    const finish = pendingMemberLoads.get(channelId);
    pendingMemberLoads.delete(channelId);
    finish?.();
  },
  federation: federationScenario?.federationControl,
  setInstanceRole: setAuthInstanceRole,
  pendingSends,
  heldSends,
  pinned,
  searchRequests: searchMock.requests,
  pollRequests,
  desktopCalls,
  splitRequests,
  // someone else votes: the server's tallies move, and the channel is told the counts only
  peerPollVote(channelId: number, messageId: number, optionIds: number[]) {
    const target: any = histories.get(channelId)!.find((item) => item.id === messageId);
    target.poll = {
      ...target.poll,
      options: target.poll.options.map((option: any) => ({
        ...option,
        votes: option.votes + (optionIds.includes(option.id) ? 1 : 0),
      })),
      totalVoters: target.poll.totalVoters + 1,
    };
    deliver(SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED, {
      channelId,
      messageId,
      options: target.poll.options.map((option: any) => ({ id: option.id, votes: option.votes })),
      totalVoters: target.poll.totalVoters,
      endsAt: target.poll.endsAt,
    });
  },
  typing(channelId: number, userIds: number[]) {
    deliver(SocketEventType.CHANNEL_TYPING, { channelId, typing: userIds.map((userId) => ({ userId })) });
  },
  presence(activeStatus: string) {
    deliver(SocketEventType.USER_STATUS, { userId: 1, activeStatus, statusMessage: null, statusEmoji: null });
  },
  profileMessages,
  buzzRequests,
  profileRequests,
  profileUpdates,
  botProfileUpdates,
  botListRequests,
  rtcRequests,
  rtcReleaseRequests,
  gifSearches,
  resolveToken(channelId: number) {
    rtcRequests
      .filter((request) => request.channelId === channelId)
      .at(-1)!
      .resolve({
        participantToken: `token-${channelId}`,
        serverUrl: "wss://test.invalid",
        roomName: `room-${channelId}`,
        encryptionKey: null,
      });
  },
  voiceMoves,
  layoutCalls,
  pauseLayoutSaves() {
    pauseLayoutSaves = true;
  },
  finishLayoutSave(fail = false) {
    const finish = pendingLayoutSaves.shift();
    if (!finish) throw new Error("No layout save is pending");
    finish(fail);
  },
  resumeLayoutSaves() {
    pauseLayoutSaves = false;
    while (pendingLayoutSaves.length) pendingLayoutSaves.shift()!(false);
    releaseLayoutLoad?.();
    releaseLayoutLoad = undefined;
    delayedLayoutLoadServer = null;
  },
  delayNextLayoutLoad(serverId: number) {
    delayedLayoutLoadServer = serverId;
  },
  hasPendingLayoutLoad() {
    return !!releaseLayoutLoad;
  },
  finishLayoutLoad() {
    releaseLayoutLoad?.();
    releaseLayoutLoad = undefined;
  },
  savedLayout,
  afkRequests,
  voiceStateRequests,
  failVoiceState() {
    failNextVoiceState = true;
  },
  setSelfAudio(muted: boolean, deafened: boolean) {
    const self = livekitState.participants.find((person) => person.isLocal);
    if (self) self.isMicrophoneEnabled = !muted;
    livekitState.isDeafened = deafened;
    notifyVoiceState();
    deliver(SocketEventType.CHANNEL_LIVE_UPDATED, {
      channelId: 11,
      channelLive: liveChannelStore.get(11),
    });
  },
  setVoiceConnected(connected: boolean, sid?: string) {
    livekitState.isConnected = connected;
    const self = livekitState.participants.find((person) => person.isLocal);
    if (self && sid) self.sid = sid;
    notifyVoiceState();
    deliver(SocketEventType.CHANNEL_LIVE_UPDATED, {
      channelId: 11,
      channelLive: liveChannelStore.get(11),
    });
  },
  setSocketConnected,
  setAfkTimeout(seconds: number) {
    const server = control.data.servers.find((item: any) => item.id === 1);
    deliver(SocketEventType.SERVER_UPDATED, {
      server: {
        ...server,
        config: JSON.stringify({ ...JSON.parse(server.config || "{}"), afkTimeoutSeconds: seconds }),
      },
    });
  },
  setSelfSpeaking(speaking: boolean) {
    const self = livekitState.participants.find((person) => person.isLocal);
    if (self) self.isSpeaking = speaking;
    // The real LiveKit provider re-renders on speaker changes. A data event
    // provides that render in this fixture's deterministic call mock.
    deliver(SocketEventType.CHANNEL_LIVE_UPDATED, {
      channelId: 11,
      channelLive: liveChannelStore.get(11),
    });
  },
  voiceJoins,
  streamRequests,
  finishVoiceJoin,
  voiceLeaves,
  audioSettingsUpdates,
  moderationCalls,
  serverActions,
  acknowledgedNotices,
  badgesSeen,
  badgeUpdates,
  ownBadge,
  deliver,
  userStream(channelId: number, streamType: "screen" | "webcam" | null = "screen", userId = 2) {
    deliver(SocketEventType.CHANNEL_LIVE_UPDATED, {
      channelId,
      channelLive: {
        channelId,
        serverId: channels.find((item) => item.id === channelId)?.serverId ?? null,
        channelGuid: `channel-${channelId}`,
        users: [
          {
            ...peers.find((peer) => peer.id === userId),
            isMuted: false,
            isDeaf: false,
            streams: streamType ? [{ streamType, streamData: {} }] : [],
          },
        ],
        typing: [],
        lastUpdated: Date.now(),
      },
    });
  },
  /** this client is in call 11 alongside the peer; takes effect on the next render */
  selfInCall() {
    livekitState.isConnected = true;
    livekitState.participants = [
      {
        sid: "PA_self",
        identity: "self-guid",
        name: "owner",
        isLocal: true,
        isSpeaking: false,
        isMicrophoneEnabled: true,
        hasCamera: false,
        hasScreenShare: false,
        hasScreenAudio: false,
      },
      {
        sid: "PA_peer",
        identity: "peer",
        name: "peer",
        isLocal: false,
        isSpeaking: false,
        isMicrophoneEnabled: true,
        hasCamera: new URLSearchParams(location.search).has("tiles"),
        hasScreenShare: false,
        hasScreenAudio: false,
      },
    ];
    notifyVoiceState();
    deliver(SocketEventType.CHANNEL_PARTICIPANT_JOINED, {
      channelId: 11,
      channelLive: {
        users: [
          { id: 1, guid: "self-guid", username: "owner", streams: [] },
          { id: 2, guid: "peer", username: "peer", streams: [] },
        ],
      },
    });
  },
  voiceParticipant() {
    deliver(SocketEventType.CHANNEL_PARTICIPANT_JOINED, {
      channelId: 11,
      channelLive: { users: [{ id: 2, guid: "peer", username: "peer", streams: [] }] },
    });
  },
  voiceMove(sourceChannelId = 11) {
    deliver(SocketEventType.VOICE_MOVE_REQUESTED, {
      sourceChannelId,
      channelId: 99,
      serverId: 1,
      temporary: true,
      hidden: true,
      channel: { ...channel(99, 1), name: "Restricted voice", type: "SERVER_VOICE" },
    });
  },
  voiceLeave() {
    deliver(SocketEventType.VOICE_ACCESS_REVOKED, { channelId: 99 });
  },
  /** the server took this user out of a call: a moderator, or (with the reason) their own join elsewhere */
  voiceDisconnected(channelId: number, reason?: string) {
    deliver(SocketEventType.VOICE_DISCONNECTED, { channelId, ...(reason ? { reason } : {}) });
  },
  data: null as any,
  sounds,
  notifications,
  historyCalls,
  delayed,
  deletedMessages,
  scrollHistory(count = 80, channelId = 30) {
    histories.set(
      channelId,
      Array.from({ length: count }, (_, index) => message(channelId * 200 + index, channelId)),
    );
  },
  delayOlderHistory() {
    delayOlderHistory = true;
  },
  releaseOlderHistory() {
    delayOlderHistory = false;
    releaseOlderHistory?.();
    releaseOlderHistory = null;
  },
  delayedAttachments,
  delayAttachments() {
    api.media.downloadAttachment = (url) => new Promise<Blob>((resolve) => delayedAttachments.set(url, resolve));
  },
  async releaseAttachment(url: string) {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 240;
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(new Error("Could not create test image"))),
        "image/png",
      ),
    );
    delayedAttachments.get(url)!(blob);
    delayedAttachments.delete(url);
  },
  ownHistory() {
    histories.set(
      30,
      [6000, 6001, 6002, 6003].map((id) => message(id, 30, user.id)),
    );
  },
  chatHistory() {
    api.media.downloadAttachment = async (url) => {
      if (url === "/api/v1/media/message_attachment/media:long-name")
        return new Blob(["attachment"], { type: "application/octet-stream" });
      if (url !== "/api/v1/media/message_attachment/media:wide-image") throw new Error("Unknown test attachment");
      const canvas = document.createElement("canvas");
      canvas.width = 1200;
      canvas.height = 300;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "blue";
      context.fillRect(0, 0, canvas.width, canvas.height);
      return new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not create test image"))), "image/png"),
      );
    };
    histories.set(
      30,
      Array.from({ length: 80 }, (_, index) => ({
        ...message(5000 + index, 30),
        media:
          index === 79
            ? [
                {
                  id: 1,
                  extension: "png",
                  filename: "wide image",
                  size: 100,
                  url: "/api/v1/media/message_attachment/media:wide-image",
                },
                {
                  id: 2,
                  extension: "txt",
                  filename: "longfilename".repeat(40) + ".txt",
                  size: 100,
                  url: "/api/v1/media/message_attachment/media:long-name",
                },
              ]
            : [],
        content:
          index === 79
            ? "Normal words should wrap at spaces. ".repeat(5) +
              "\n" +
              "longword".repeat(60) +
              "\n> " +
              "quoted".repeat(60) +
              "\n```\n" +
              "code_".repeat(100) +
              "\n```\nafter code\nsecond line"
            : "Earlier message " + index,
      })),
    );
  },
  delayHistory: () => {
    delayHistory = true;
  },
  releasePeers: () => releasePeerSettings!(),
  releaseProfile: () => releaseProfile(),
  storeWithoutSocket(id: number, channelId = 30) {
    histories.get(channelId)!.push(message(id, channelId));
  },
  // deleted on the server while this client's socket was down: no event follows
  dropWithoutSocket(id: number, channelId = 30) {
    const items = histories.get(channelId)!;
    items.splice(
      items.findIndex((item) => item.id === id),
      1,
    );
  },
  contextScenario() {
    histories.set(
      30,
      Array.from({ length: 202 }, (_, index) => message(3000 + index, 30, index === 201 ? 3 : 2)),
    );
    api.read.getReadState = async () =>
      ({ channelRead: { lastReadAt: new Date(3000 * 1000).toISOString(), unreadCount: 1 } }) as any;
  },
  // the server's read position in every channel: read up to `messageId`, with `unreadCount` after it
  readUpTo(messageId: number, unreadCount: number) {
    api.read.getReadState = async () =>
      ({
        channelRead: { lastReadAt: new Date(messageId * 1000).toISOString(), unreadCount, mentionCount: 0 },
      }) as any;
  },
  emit(id: number, channelId = 30, createdBy = 2, mentionUserIds?: number[], extra: Record<string, unknown> = {}) {
    const item = { ...message(id, channelId, createdBy, mentionUserIds), ...extra };
    incoming.push(item);
    histories.get(channelId)!.push(item);
    deliver(SocketEventType.CHANNEL_MESSAGE_ADDED, { message: item });
  },
  remoteMute(isMuted: boolean) {
    settings[2] = { peerId: 2, isMuted, maskedStatus: null, volumePercent: null };
    deliver(SocketEventType.PEER_SETTING_UPDATED, { peerSetting: settings[2] });
  },
};
(window as any).regression = control;
reviewScenario?.configureReview(control);
federationScenario?.configureFederation();

function Probe() {
  const data = useMovedData();
  const currentUser = useCurrentUser();
  const accountActions = useAccountActions();
  const instanceConfig = useInstanceConfig();
  const peers = usePeerSettings();
  const users = useUserLookup();
  const getDisplayName = useDisplayName();
  const servers = useServers();
  const roles = useServerRoles(data.currentServer?.id);
  const openLayout = useServerLayout(data.selectedServerId);
  const privateChannels = useConversations();
  const serverMembers = useServerMembers(data.currentServer?.id);
  const route = useLocation();
  const navigate = useNavigate();
  const [draft, setDraft] = useState("");
  const params = new URLSearchParams(location.search);
  // slow mode as ChannelView hands it over: a cooldown from a message just sent
  const [slowModeReadyAt] = useState(() => (params.has("slow") ? Date.now() + 90_000 : null));
  // what specs drive as `regression.data`: the data context, with what has moved out of it
  control.data = {
    ...data,
    currentUser,
    ...accountActions,
    ...instanceConfig,
    ...peers,
    ...users,
    getDisplayName,
    servers,
    roles,
    ...serverStoreActions,
    ...friendActions,
    // the open server's channels and categories, as the context had them
    channels: openLayout.channels,
    serverChannels: openLayout.channels,
    categories: openLayout.categories,
    serverCategories: openLayout.categories,
    ...channelActions,
    privateChannels,
    ...conversationActions,
    serverMembers,
  };
  control.navigate = navigate;
  if (FederationProbe) return <FederationProbe />;
  if (CssPreferencesFixture) return <CssPreferencesFixture />;
  if (ReviewProbe) return <ReviewProbe />;
  if (params.has("emojiImport")) return <EmojiManager />;
  if (params.has("badges")) return <BadgeManager scope={{ kind: "instance" }} />;
  if (ActivityProbe) return <ActivityProbe />;
  if (new URLSearchParams(location.search).has("rtc"))
    return (
      <React.StrictMode>
        <RealLivekitProvider>
          <RTCProbe />
        </RealLivekitProvider>
      </React.StrictMode>
    );
  if (new URLSearchParams(location.search).has("server")) {
    return (
      <div
        className="modern-shell"
        data-layout="fusion"
        style={{ height: "100vh", display: "flex", flexDirection: "row" }}>
        <div style={{ width: 620, overflow: "auto" }}>
          <ShellServers />
        </div>
        <ChannelLists />
        {/* your own row, as a member list or message author shows it */}
        <UserMenu userId={1} serverId={data.selectedServerId ?? undefined} card={false}>
          <button type="button">Self menu</button>
        </UserMenu>
        <ServerSettingsHost />
        <ServerActionDialogs />
      </div>
    );
  }
  if (new URLSearchParams(location.search).has("voice")) {
    return (
      <div
        className="modern-shell"
        data-layout="fusion"
        style={{ height: "100vh", display: "flex", flexDirection: "row" }}>
        <VoiceMoveBridge />
        <ChannelLists />
        {params.has("tiles") && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: 16 }}>
            {[
              { userId: 1, name: "owner", isLocal: true },
              { userId: 2, name: "peer", isLocal: false, camera: previewCamera },
            ].map(({ camera, ...person }) => (
              <PersonTile
                key={person.userId}
                person={{
                  ...person,
                  sid: `PA_${person.name}`,
                  identity: person.name,
                  username: person.name,
                  speaking: false,
                  muted: false,
                  deafened: false,
                  camera: !!camera,
                  screen: false,
                }}
                camera={camera}
                serverId={1}
                voice={{ channelId: 11, channelName: "channel-11" }}
                style={{ width: 540, height: 304 }}
              />
            ))}
          </div>
        )}
      </div>
    );
  }
  if (params.has("channelMembersSplit") && data.currentChannel) {
    return (
      <div style={{ width: "100%", height: "100vh", display: "flex", minWidth: 0 }}>
        <div data-testid="primary-members-pane" style={{ flex: 1, display: "flex", minWidth: 0 }}>
          <ChannelView
            channelId={data.currentChannel.id}
            channelName={data.currentChannel.name}
            channelType={data.currentChannel.type}
            showMembers
            onToggleMembers={() => {}}
          />
        </div>
        <div data-testid="secondary-members-pane" style={{ flex: 1, display: "flex", minWidth: 0 }}>
          <SplitConversation channelId={20} serverId={2} />
        </div>
      </div>
    );
  }
  if ((params.has("composer") || params.has("channelMembers")) && data.currentChannel) {
    return (
      <div style={{ width: "100%", height: "100vh", display: "flex", minWidth: 0 }}>
        <ChannelView
          channelId={data.currentChannel.id}
          channelName={data.currentChannel.name}
          channelType={data.currentChannel.type}
          showMembers={params.has("channelMembers")}
          onToggleMembers={() => {}}
        />
      </div>
    );
  }
  if (new URLSearchParams(location.search).has("chat")) {
    return (
      <div style={{ width: "100%", height: "100vh", display: "flex", minWidth: 0 }}>
        <TextChannelContent
          channelId={data.selectedChannelId ?? undefined}
          channelName="Chat"
          isPrivate
          messages={data.sortedMessages}
          messageInput={draft}
          setMessageInput={setDraft}
          isCallExpanded={false}
          onSend={() => {}}
          slowMode={slowModeReadyAt ? { seconds: 120, readyAt: slowModeReadyAt } : null}
          onOpenUserProfile={() => {}}
          lastReadAt={null}
          unreadCount={0}
          initialScrollMessageId={data.initialScrollTargetMessageId}
          jumpToMessageId={data.pendingJumpMessageId}
          onJumpMessageHandled={data.clearPendingJumpMessageId}
          forceShowJumpToLatest={data.isMessageContextWindow && data.hasMoreNewerMessages}
          onJumpToLatest={data.jumpToLatest}
          onReadCandidate={async () => {}}
        />
      </div>
    );
  }
  return (
    <>
      <output data-testid="ready">{String(!data.isLoadingInitialData)}</output>
      <output data-testid="route">{route.pathname}</output>
      <output data-testid="channel">{data.selectedChannelId}</output>
      <output data-testid="server">{data.selectedServerId ?? "home"}</output>
      <output data-testid="messages">{data.sortedMessages.map((item) => item.id).join(",")}</output>
      <output data-testid="newer">{String(data.hasMoreNewerMessages)}</output>
      <output data-testid="badge">{data.unreadByChannel[30] ?? 0}</output>
      <output data-testid="total">{data.totalUnreadCount}</output>
      <output data-testid="error">{data.channelDataError ?? ""}</output>
      <div data-testid="activity-badge">
        <UnreadBadge
          count={data.totalUnreadCount}
          mentions={
            data.privateMentionCount + Object.values(data.mentionsByServer).reduce((total, count) => total + count, 0)
          }
        />
      </div>
      {/* volume belongs to a call, so the menu is given one; `card` off keeps
          this about the menu rather than the profile popover */}
      <UserMenu userId={2} card={false} voice={{ channelId: 11, channelName: "Lobby" }}>
        <button type="button">Peer menu</button>
      </UserMenu>
      <UserMenu userId={2}>
        <button type="button">Peer profile</button>
      </UserMenu>
      {params.has("bot") && (
        <>
          <UserMenu userId={4} serverId={botServerId} messageOnDoubleClick dragToSplit>
            <button type="button">Bot profile</button>
          </UserMenu>
          <ServerSettingsHost />
        </>
      )}
      {params.has("streamJoin") && data.selectedChannelId === 10 && (
        <UserMenu userId={2} card={false}>
          <button type="button" onClick={() => data.selectChannel(30)}>
            Peer conversation
          </button>
        </UserMenu>
      )}
      {/* carries profile class names outside any profile, which profile CSS must not reach */}
      <h3 className="profile-display-name" data-testid="profile-decoy">
        decoy
      </h3>
      {profileSettings && (
        <div style={{ width: 1000 }}>
          <ProfileSettings />
        </div>
      )}
      {botProfileSettings && (
        <div style={{ width: 1000 }}>
          <ProfileSettings bot={{ id: 7, serverId: 1, userId: 4, name: "Release bot", username: "Release_bot" }} />
        </div>
      )}
      {/* every picture shape, drawn with the initials a user without a picture gets */}
      {new URLSearchParams(location.search).has("shapes") &&
        AVATAR_SHAPES.map((shape) => (
          <span key={shape} data-testid={`shape-${shape}`}>
            <UserAvatar user={{ id: 9, username: "shape" } as any} shape={shape} size="lg" />
          </span>
        ))}
      <div style={{ marginTop: 320, height: 72 }}>
        <MessageInput value={draft} onChange={setDraft} onSend={() => {}} />
      </div>
      <output data-testid="draft">{draft}</output>
      <div data-testid="rendered-message">
        <MessageContent content={draft} customEmojiByName={{}} />
      </div>
    </>
  );
}

function RTCProbe() {
  const rtc = useRealLivekit();
  const room = useRef<Room | null>(null);
  const [selected, setSelected] = useState<number | null>(
    new URLSearchParams(location.search).has("initialVoice") ? 11 : null,
  );
  useVoiceSelection(selected, selected !== null, rtc.connectedChannelId, rtc.userLeftChannelId, rtc.joinRTC);
  return (
    <>
      <button onClick={() => setSelected(11)}>Select first voice</button>
      <button onClick={() => setSelected(12)}>Select second voice</button>
      <button onClick={() => rtc.joinRTC(12)}>Moderator move</button>
      <button onClick={() => rtc.joinRTC(selected!)}>Rejoin selected voice</button>
      <button
        onClick={() => {
          room.current = new Room();
          rtc._setActiveRoom(room.current);
          room.current.emit(RoomEvent.Connected);
          rtc._updateRoomState({ isConnected: true, connectionState: "connected" });
        }}>
        Connect room
      </button>
      <button onClick={() => room.current?.emit(RoomEvent.Disconnected, DisconnectReason.DUPLICATE_IDENTITY)}>
        Joined on mobile
      </button>
      <button onClick={rtc.leaveRTC}>Leave voice</button>
      <output data-testid="rtc-channel">{rtc.connectedChannelId ?? "none"}</output>
      <output data-testid="rtc-token">{rtc.livekitToken ?? "none"}</output>
    </>
  );
}

/** Production Fusion surfaces use the same navigation contract in every fixture. */
function FixtureShell({ children }: { children: React.ReactNode }) {
  const data = useMovedData();
  const [joining, setJoining] = useState(false);
  const [page, setPage] = useState<ShellContextValue["page"]>("friends");
  const go = (next: ShellContextValue["page"]) => {
    setPage(next);
    data.selectChannel(null);
    data.selectServer(null);
  };
  const shell: ShellContextValue = {
    page,
    goHome: () => go("home"),
    goFriends: () => go("friends"),
    goBack: () => {
      go("friends");
      return true;
    },
    goInbox: () => go("inbox"),
    openServer: (id) => {
      setPage("conversation");
      data.selectServer(id);
    },
    openChannel: (id, serverId) => {
      setPage("conversation");
      if (serverId !== undefined) data.selectServer(serverId);
      data.selectChannel(id);
    },
    openMessage: async (channelId, messageId, serverId) => {
      data.selectServer(serverId);
      await data.selectChannel(channelId);
      await data.jumpToMessage(messageId);
    },
    openSplit: () => {},
    openSettings: () => {},
    openInstanceManage: () => {},
    createServer: () => {},
    joinServer: () => setJoining(true),
    voiceServerId: null,
  };
  return (
    <ShellContext.Provider value={shell}>
      {children}
      <JoinServerDialog open={joining} onOpenChange={setJoining} />
    </ShellContext.Provider>
  );
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <NotificationSettingsProvider>
      <DataBootstrap>
        <MessageNotificationsBridge />
        {new URLSearchParams(location.search).has("afk") && <VoiceAfkBridge />}
        {new URLSearchParams(location.search).has("voiceState") && <VoiceStateBridge />}
        {new URLSearchParams(location.search).has("notificationExtras") && (
          <>
            <IncomingCallBridge />
            <UrgentMessageBridge />
          </>
        )}
        <DesktopBadgeBridge />
        <ModerationDialogs />
        <ModerationNoticeBridge />
        <BadgeAwardBridge />
        <ThemeProvider>
          <Toaster />
          <FixtureShell>
            <Probe />
          </FixtureShell>
        </ThemeProvider>
      </DataBootstrap>
    </NotificationSettingsProvider>
  </MemoryRouter>,
);
