import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { api, SocketEventType, type IClientPreferences } from "@refract-chat/sdk";
import ChatArea from "../../src/pages/ChatArea";
import { AppLoadingProvider } from "../../src/components/AppLoading";
import { NsfwChannelSettings } from "../../src/components/settings/NsfwChannelSettings";
import { DataBootstrap } from "../../src/components/DataBootstrap";
import { NotificationSettingsProvider } from "../../src/contexts/NotificationSettingsContext";
import { usePreferences } from "../../src/contexts/PreferencesContext";
import { ThemeProvider } from "../../src/contexts/ThemeContext";
import { PreferencesProvider, deliver, user, voiceJoins } from "./contexts";
import { useMovedData } from "./movedData";
import "./styles.css";

const savedPreferences = JSON.parse(sessionStorage.getItem("nsfwSavedPreferences") ?? "{}");
Object.assign(user, { guid: "nsfw-owner", preferences: savedPreferences });
const author = { id: 2, username: "peer", displayName: "Peer", activeStatus: "online" };
const channels = [
  { id: 10, serverId: 1, name: "mature", type: "SERVER_TEXT", isNsfw: true },
  { id: 20, serverId: 1, name: "public", type: "SERVER_TEXT", isNsfw: false },
  { id: 30, serverId: 1, name: "second-mature", type: "SERVER_TEXT", isNsfw: true },
];
const writes: IClientPreferences[] = [];
const historyCalls: number[] = [];
const readCalls: number[][] = [];
const readStateCalls: number[] = [];
const histories = new Map(
  channels.map((channel) => [
    channel.id,
    [
      {
        id: channel.id * 100,
        guid: `message-${channel.id}`,
        channelId: channel.id,
        createdBy: author.id,
        author,
        content: `Content of ${channel.name}`,
        createdAt: 1000,
        updatedAt: 1000,
      },
    ],
  ]),
);

Object.assign(api.instance, { getLocalDetails: async () => ({ instanceDetails: {} }) });
Object.assign(api.emoji, { listEmojis: async () => ({ packs: [] }) });
Object.assign(api.peer, { getPeerSettings: async () => ({ peerSettings: [] }) });
Object.assign(api.notifications, { getSettings: async () => ({ servers: [], channels: [] }) });
Object.assign(api.server, {
  getUserServers: async () => ({
    servers: [
      {
        id: 1,
        name: "Test server",
        createdBy: user.id,
        members: [user, author].map((person) => ({ userId: person.id, user: person, roles: [] })),
      },
    ],
  }),
  getServerChannels: async () => ({ channels: structuredClone(channels), categories: [] }),
});
Object.assign(api.role, { listServerRoles: async () => ({ roles: [] }) });
Object.assign(api.channel, {
  getPrivateChannels: async () => ({ channels: [] }),
  getChannelMembers: async () => ({ members: [user, author] }),
});
Object.assign(api.live, {
  getPrivateLiveData: async () => ({ channels: [] }),
  getServersLiveData: async () => ({ channels: [] }),
  getServerLiveData: async () => ({ channels: [] }),
  getChannelLiveData: async () => ({ channels: [] }),
});
Object.assign(api.message, {
  getChannelPins: async () => ({ pins: [] }),
  getChannelMessages: async (channelId: number) => {
    historyCalls.push(channelId);
    return { items: structuredClone(histories.get(channelId) ?? []), hasMore: false };
  },
});
Object.assign(api.read, {
  getChannelUnreadCounts: async () => ({ unreadCounts: {}, mentionCounts: {} }),
  getReadState: async (channelId: number) => {
    readStateCalls.push(channelId);
    return { channelRead: null };
  },
  updateReadPosition: async (channelId: number, messageId: number) => {
    readCalls.push([channelId, messageId]);
    return {};
  },
});
Object.assign(api.friends, {
  getFriends: async () => ({ friendships: [] }),
  getIncomingFriendRequests: async () => ({ requests: [] }),
  getOutgoingFriendRequests: async () => ({ requests: [] }),
  getBlockedUsers: async () => ({ blocked: [] }),
});
Object.assign(api.user, {
  updateUserPreferences: async (preferences: IClientPreferences) => {
    writes.push(structuredClone(preferences));
    sessionStorage.setItem("nsfwSavedPreferences", JSON.stringify(preferences));
    deliver(SocketEventType.USER_UPDATE, { user: { ...user, preferences: structuredClone(preferences) } });
    return { preferences };
  },
});

function Probe() {
  const data = useMovedData();
  const prefs = usePreferences();
  const [settings, setSettings] = useState(false);
  Object.assign(window, {
    nsfwRegression: {
      data,
      writes,
      historyCalls,
      readCalls,
      readStateCalls,
      voiceJoins,
      markNsfw(channelId: number, isNsfw: boolean) {
        Object.assign(channels.find((channel) => channel.id === channelId)!, { isNsfw });
        deliver(SocketEventType.SERVER_CHANNELS_UPDATED, {
          serverId: 1,
          channels: structuredClone(channels),
          categories: [],
        });
      },
    },
  });
  return (
    <>
      <div style={{ display: "flex", gap: 8 }}>
        <output data-testid="ready">
          {String(prefs.isLoaded && !data.isLoadingInitialData && !data.isLoadingServerData && !!data.currentChannel)}
        </output>
        <button onClick={() => data.selectChannel(10)}>Open mature</button>
        <button onClick={() => data.selectChannel(20)}>Open public</button>
        <button onClick={() => data.selectChannel(30)}>Open second mature</button>
        <button onClick={() => setSettings((before) => !before)}>Appearance settings</button>
      </div>
      {settings ? (
        <div role="region" aria-label="Appearance settings">
          <NsfwChannelSettings />
        </div>
      ) : null}
      <div style={{ height: "calc(100vh - 32px)" }}>
        <ChatArea />
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <PreferencesProvider>
      <NotificationSettingsProvider>
        <DataBootstrap>
          <ThemeProvider>
            <AppLoadingProvider>
              <Probe />
            </AppLoadingProvider>
          </ThemeProvider>
        </DataBootstrap>
      </NotificationSettingsProvider>
    </PreferencesProvider>
  </MemoryRouter>,
);
