import {
  hasServerPermission,
  parsePermissionMask,
  type IFriendship,
  type IServer,
  type IServerRole,
  type IUserOwn,
  type ServerPermission,
} from "@refract-chat/sdk";

export interface UserRelationships {
  friends: IFriendship[];
  incoming: IFriendship[];
  outgoing: IFriendship[];
  blocked: IFriendship[];
}

/** Use the other user's identity, never a friendship row's id, to find an action target. */
export function relationshipWith(relationships: UserRelationships, userId: number) {
  const matches = (entry: IFriendship) =>
    entry.user?.id === userId || entry.initiatorId === userId || entry.recipientId === userId;
  return {
    friend: relationships.friends.find(matches),
    incoming: relationships.incoming.find(matches),
    outgoing: relationships.outgoing.find(matches),
    blocked: relationships.blocked.find(matches),
  };
}

/**
 * Match the server's ownership/admin protection and role hierarchy. The API
 * remains authoritative if membership changes while this menu is open.
 */
export function userActionPermissions(server: IServer | undefined, actor: IUserOwn | null, targetId: number) {
  const ownMember = server?.members?.find((member) => member.userId === actor?.id);
  const target = server?.members?.find((member) => member.userId === targetId);
  const isOwner = !!actor && server?.createdBy === actor.id;
  const isSelf = actor?.id === targetId;
  const maskOf = (roles: IServerRole[]) =>
    roles.reduce((mask, role) => mask | parsePermissionMask(role.serverPermissionMask), 0n);
  const ownMask = maskOf(ownMember?.roles ?? []);
  const allowed = (permission: ServerPermission) =>
    !!ownMember && (isOwner || hasServerPermission(ownMask, permission));
  const moderatable =
    !!ownMember &&
    !!target &&
    !isSelf &&
    server?.createdBy !== targetId &&
    (isOwner || !hasServerPermission(maskOf(target.roles ?? []), "server_admin"));
  const ownPosition = Math.min(...(ownMember?.roles ?? []).map((role) => role.position));
  const targetPosition = Math.min(...(target?.roles ?? []).map((role) => role.position));
  const managesEveryRole = isOwner || actor?.instanceRole === "ADMIN";

  return {
    nickname:
      !!target && (isSelf || (moderatable && allowed("manage_nicknames") && (isOwner || ownPosition < targetPosition))),
    timeout: moderatable && allowed("timeout_members"),
    kick: moderatable && allowed("manage_members"),
    ban: moderatable && allowed("ban_members"),
    disconnect: moderatable,
    admin: allowed("server_admin"),
    roles: !!target && !isSelf && !target.user.isBot && allowed("assign_roles"),
    canManageRole: (role: IServerRole) =>
      role.systemKey !== "owner" && (managesEveryRole || role.position > ownPosition),
  };
}
