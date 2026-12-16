import { useSyncExternalStore } from "react";

let ready = !new URLSearchParams(location.search).has("waitForAuth");
const listeners = new Set<() => void>();
export function finishBootstrap() {
  ready = true;
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const userId = Number(new URLSearchParams(location.search).get("userId") || 7);
export const useAuth = () => ({
  userId,
  isAuthenticated: true,
  isLoading: !useSyncExternalStore(subscribe, () => ready),
});
// the call the fixture joins: a voice channel in a server, for the rejoin offer to name
const servers = [{ id: 3, name: "Lounge" }];
const channels = [{ id: 42, serverId: 3, name: "General", type: "SERVER_VOICE" }];
export const useFixtureData = () => ({
  streamingLimits: {},
  currentUser: { id: userId },
  isLoadingInitialData: !useSyncExternalStore(subscribe, () => ready),
  servers,
  channels,
  privateChannels: [],
});
// src/hooks/useServers and src/hooks/useChannels, from the same fixture servers and channels
export const useServers = () => servers;
export const useChannel = (channelId: number | null | undefined) =>
  channels.find((channel) => channel.id === channelId);
// src/hooks/useAppStatus: the workspace is loading until the fixture finishes its bootstrap
export const useStartupStatus = () => ({
  loading: !useSyncExternalStore(subscribe, () => ready),
  error: null,
  version: 0,
});
// src/hooks/useConversations: no direct messages in this fixture
export const useConversations = () => [];
export const usePreferences = () => ({
  preferences: {},
  isLoaded: useSyncExternalStore(subscribe, () => ready),
  version: 1,
  updatePreferences() {},
});

// src/hooks/useCurrentUser, from this fixture's own signed-in user
export const useCurrentUser = () => useFixtureData().currentUser;
export const useOwnStatus = () => "offline";
export const useIsDoNotDisturb = () => () => false;
// src/hooks/useInstanceConfig: the instance settings this fixture gives its data
export const useInstanceConfig = () => useFixtureData();
