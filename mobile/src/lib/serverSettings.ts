import {
  hasServerPermission,
  parsePermissionMask,
  type IServer,
  type IServerRole,
  type IUserOwn,
  type ServerPermission,
} from "@refract-chat/sdk";

/**
 * Match the API's server-wide grants; channel masks cannot grant settings
 * access. A copy of another instance's server counts too: what is changed
 * here is passed to its owner, which decides by the roles it gave this user.
 */
export function canChangeServerSetting(
  server: IServer | undefined | null,
  user: IUserOwn | null,
  permission: ServerPermission,
): boolean {
  if (!server || !user) return false;
  const member = server.members?.find((entry) => entry.userId === user.id);
  if (!member) return false;
  // an instance admin here is no one special on the instance that owns a copy
  if (user.instanceRole === "ADMIN" && !server.instance) return true;
  if (server.createdBy === user.id) return true;
  const mask = (member.roles ?? []).reduce(
    (merged, role) => merged | parsePermissionMask(role.serverPermissionMask ?? role.permissions),
    0n,
  );
  return hasServerPermission(mask, permission);
}

/**
 * Whether this user may invite people to a server, as the API's
 * `create_invites` check has it. A copy of another instance's server counts
 * too: its owner decides, from the roles it gave this user there.
 */
export function canInviteToServer(server: IServer | undefined | null, user: IUserOwn | null): boolean {
  if (!server || !user) return false;
  const member = server.members?.find((entry) => entry.userId === user.id);
  if (!member) return false;
  // an instance admin here is no one special on the instance that owns a copy
  if ((user.instanceRole === "ADMIN" && !server.instance) || server.createdBy === user.id) return true;
  const mask = (member.roles ?? []).reduce(
    (merged, role) => merged | parsePermissionMask(role.serverPermissionMask ?? role.permissions),
    0n,
  );
  return hasServerPermission(mask, "create_invites");
}

export function canOpenServerSettings(server: IServer | undefined | null, user: IUserOwn | null): boolean {
  return ["manage_server", "update_channels", "delete_channels"].some((permission) =>
    canChangeServerSetting(server, user, permission as ServerPermission),
  );
}

export function canOpenChannelSettings(server: IServer | undefined | null, user: IUserOwn | null): boolean {
  return (
    canChangeServerSetting(server, user, "update_channels") || canChangeServerSetting(server, user, "delete_channels")
  );
}

export function roleAlwaysSeesChannels(role: IServerRole): boolean {
  return (
    role.systemKey === "owner" || hasServerPermission(parsePermissionMask(role.serverPermissionMask), "server_admin")
  );
}

/** Access lists may include the caller's own role, but cannot change a higher role. */
export function canChangeChannelRoleAccess(server: IServer, user: IUserOwn | null, role: IServerRole): boolean {
  if (!canChangeServerSetting(server, user, "update_roles") || !user) return false;
  if (server.createdBy === user.id || (user.instanceRole === "ADMIN" && !server.instance)) return true;
  const ownRoles = server.members?.find((member) => member.userId === user.id)?.roles ?? [];
  const highestPosition = Math.min(...ownRoles.map((ownRole) => ownRole.position));
  return role.position >= highestPosition;
}

/** Numeric settings must be whole numbers, including a deliberate zero to disable them. */
export function settingInteger(value: string, maximum: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= maximum ? parsed : null;
}
