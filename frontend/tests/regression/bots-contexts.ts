import { useSyncExternalStore } from "react";
import { ALL_SERVER_PERMISSIONS, ALL_CHANNEL_PERMISSIONS } from "@refract-chat/sdk";

let serverId = 1;
const listeners = new Set<() => void>();
const subscribe = (callback: () => void) => {
  listeners.add(callback);
  return () => listeners.delete(callback);
};
export function switchBotServer() {
  serverId = serverId === 1 ? 2 : 1;
  listeners.forEach((callback) => callback());
}
export const useAuth = () => ({ instanceRole: "USER" });
const roles = [
  {
    id: 1,
    name: "Owner",
    systemKey: "owner",
    position: 0,
    serverPermissionMask: ALL_SERVER_PERMISSIONS.toString(16),
    defaultChannelPermissionMask: ALL_CHANNEL_PERMISSIONS.toString(16),
  },
  {
    id: 2,
    name: "Admin",
    systemKey: "admin",
    position: 1,
    serverPermissionMask: ALL_SERVER_PERMISSIONS.toString(16),
    defaultChannelPermissionMask: ALL_CHANNEL_PERMISSIONS.toString(16),
  },
  {
    id: 3,
    name: "Announcements",
    systemKey: null,
    position: 2,
    serverPermissionMask: "0",
    defaultChannelPermissionMask: new URLSearchParams(location.search).has("overrideOnly") ? "1" : "3",
  },
];
export const useFixtureData = () => {
  const id = useSyncExternalStore(subscribe, () => serverId);
  return {
    // `?instance=<domain>`: a server kept on another instance, managed from this one
    currentServer: { id, createdBy: 1, instance: new URLSearchParams(location.search).get("instance") ?? undefined },
    currentUser: { id: 1, username: "owner" },
    hasServerPermission: () => true,
  };
};
// src/hooks/usePermissions: the owner may do anything
export const usePermissions = () => ({
  hasChannelPermission: () => true,
  hasChannelPermissionIn: () => true,
  hasServerPermission: () => true,
  hasServerPermissionIn: () => true,
});
// src/hooks/useSelection: the server this fixture shows
export const useCurrentServer = () => useFixtureData().currentServer;
// src/hooks/useServers: the same roles in either server, and no member records
export const useServerRoles = () => roles;
export const useServerMember = () => undefined;
// src/hooks/useUsers: nobody else is known
export const useUserLookup = () => ({ getUser: () => undefined });

// src/hooks/useCurrentUser, from this fixture's own signed-in user
export const useCurrentUser = () => useFixtureData().currentUser;
export const useOwnStatus = () => "offline";
export const useIsDoNotDisturb = () => () => false;
// src/hooks/useInstanceConfig: the instance settings this fixture gives its data
export const useInstanceConfig = () => useFixtureData();
