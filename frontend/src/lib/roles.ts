import {
  ChannelPermission,
  IServer,
  IServerMember,
  IServerRole,
  IServerRoleSystemKey,
  ServerPermission,
  channelPermissions,
  normalizeServerPermissions,
  parsePermissionMask,
  serverPermissions,
  toApiErrorResponse,
} from "@refract-chat/sdk";

/** a role's masks as the editor shows them: older coarse bits split into the fine ones they imply */
export function roleMasks(
  role: Pick<IServerRole, "serverPermissionMask" | "defaultChannelPermissionMask"> | undefined,
) {
  return {
    server: normalizeServerPermissions(parsePermissionMask(role?.serverPermissionMask)),
    channel: parsePermissionMask(role?.defaultChannelPermissionMask),
  };
}

/** `{ permission_name: true }` for every bit set, the shape the role API takes */
export function serverFlags(mask: bigint): Partial<Record<ServerPermission, boolean>> {
  return Object.fromEntries(
    (Object.keys(serverPermissions) as ServerPermission[])
      .filter((key) => (mask & serverPermissions[key]) === serverPermissions[key])
      .map((key) => [key, true]),
  );
}

export function channelFlags(mask: bigint): Partial<Record<ChannelPermission, boolean>> {
  return Object.fromEntries(
    (Object.keys(channelPermissions) as ChannelPermission[])
      .filter((key) => (mask & channelPermissions[key]) === channelPermissions[key])
      .map((key) => [key, true]),
  );
}

export const SYSTEM_ROLE_BLURBS: Record<IServerRoleSystemKey, string> = {
  owner: "Whoever created the server. Always has every permission and cannot be given to anyone else.",
  admin: "Every permission, in every channel, including private ones.",
  moderator: "Keeps order: removes messages, times out, kicks and bans, and moves people in voice.",
  member: "Everyone who joins starts here. Can chat, react, upload and talk in voice.",
  guest: "Can read and listen, nothing more.",
};

export interface IRoleBadge {
  name: string;
  color: string;
}

/**
 * The role chips on a member's profile, most authority first.
 *
 * The owner role carries the Owner label itself, so it is not added again. The
 * creator of a server that has no owner role yet - one the roles migration has
 * not reached - is still labelled Owner.
 */
export function profileRoleBadges(
  server: Pick<IServer, "createdBy"> | undefined,
  membership: Pick<IServerMember, "roles"> | undefined,
  userId: number,
): IRoleBadge[] {
  const roles = [...(membership?.roles ?? [])].sort((a, b) => a.position - b.position);
  const badges: IRoleBadge[] = roles.map((role) => ({ name: role.name, color: role.color || "#818cf8" }));

  if (server?.createdBy === userId && !roles.some((role) => role.systemKey === "owner")) {
    badges.unshift({ name: "Owner", color: "#facc15" });
  }

  if (badges.length === 0) badges.push({ name: "Member", color: "#818cf8" });
  return badges;
}

/** a member's nickname, else their username; `user` is their record (hooks/useUsers) */
export function memberName(
  member: Pick<IServerMember, "nickname"> | undefined,
  user: { username: string } | undefined,
): string {
  return member?.nickname || user?.username || "Unknown member";
}

/** the message to show for a failed role or channel request */
export function describeRoleError(error: unknown, fallback: string): string {
  const { code, message } = toApiErrorResponse(error);
  switch (code) {
    case "permission_not_held":
      return "You can only grant permissions you have yourself.";
    case "system_role_locked":
      return message || "That role is managed by the server and cannot be changed this way.";
    case "role_name_taken":
      return "Another role already has that name.";
    case "insufficient_permissions":
      return message && !/^insufficient/i.test(message)
        ? message
        : "You don't have permission to do that. You can only manage roles below your own.";
    default:
      return message || fallback;
  }
}
