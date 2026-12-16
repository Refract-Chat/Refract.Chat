import { useMemo } from "react";

import {
  ALL_CHANNEL_PERMISSIONS,
  ALL_SERVER_PERMISSIONS,
  IServerRole,
  expandServerPermissions,
  parsePermissionMask,
  serverPermissions,
} from "@refract-chat/sdk";

import { useAuth } from "../contexts/AuthContext";
import { useCurrentUser } from "./useCurrentUser";
import { useServerMember } from "./useServers";
import { useCurrentServer } from "./useSelection";

/**
 * What the signed-in member may do to roles in the open server.
 *
 * Mirrors ServerRoleService.getAuthority on the backend so the settings screens
 * can lock what the API would refuse anyway: the owner (and instance admins)
 * manage every role but the owner role; everyone else, admins included, only
 * roles below their own highest, and only with permissions they hold.
 */
export interface IRoleAuthority {
  canManageEveryRole: boolean;
  /** lowest position among the member's roles; Infinity when they hold none */
  highestPosition: number;
  grantableServerMask: bigint;
  grantableChannelMask: bigint;
  /** may this member change, remove or delete the role at all */
  canManageRole: (role: Pick<IServerRole, "position" | "systemKey">) => boolean;
  /** assigning a role also grants all of its permissions */
  canAssignRole: (
    role: Pick<IServerRole, "position" | "systemKey" | "serverPermissionMask" | "defaultChannelPermissionMask">,
  ) => boolean;
  /** may this member put the role on or take it off a channel's access list */
  canChangeChannelAccessFor: (role: Pick<IServerRole, "position">) => boolean;
}

export function useRoleAuthority(): IRoleAuthority {
  const currentServer = useCurrentServer();
  const currentUser = useCurrentUser();
  const { instanceRole } = useAuth();
  const membership = useServerMember(currentServer?.id, currentUser?.id);

  return useMemo(() => {
    const roles = membership?.roles ?? [];
    const isOwner = !!currentUser && currentServer?.createdBy === currentUser.id;
    const canManageEveryRole = isOwner || instanceRole === "ADMIN";

    const serverMask = canManageEveryRole
      ? ALL_SERVER_PERMISSIONS
      : expandServerPermissions(
          roles.reduce((mask, role) => mask | parsePermissionMask(role.serverPermissionMask), 0n),
        );
    const isAdmin = (serverMask & serverPermissions.server_admin) === serverPermissions.server_admin;
    const channelMask = isAdmin
      ? ALL_CHANNEL_PERMISSIONS
      : roles.reduce((mask, role) => mask | parsePermissionMask(role.defaultChannelPermissionMask), 0n);

    const highestPosition = canManageEveryRole
      ? -1
      : roles.reduce((highest, role) => Math.min(highest, role.position), Infinity);
    const canManageRole = (role: Pick<IServerRole, "position" | "systemKey">) =>
      role.systemKey !== "owner" && (canManageEveryRole || role.position > highestPosition);

    return {
      canManageEveryRole,
      highestPosition,
      grantableServerMask: serverMask,
      grantableChannelMask: channelMask,
      canManageRole,
      canAssignRole: (role) =>
        canManageRole(role) &&
        (expandServerPermissions(parsePermissionMask(role.serverPermissionMask)) &
          ALL_SERVER_PERMISSIONS &
          ~serverMask) ===
          0n &&
        (parsePermissionMask(role.defaultChannelPermissionMask) & ALL_CHANNEL_PERMISSIONS & ~channelMask) === 0n,
      canChangeChannelAccessFor: (role) => canManageEveryRole || role.position >= highestPosition,
    };
  }, [currentServer, currentUser, instanceRole, membership]);
}
