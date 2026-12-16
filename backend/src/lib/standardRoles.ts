import {
  ALL_CHANNEL_PERMISSIONS,
  ChannelPermission,
  IServerRoleSystemKey,
  ServerPermission,
  combineChannelPermissions,
  combineServerPermissions,
} from "@refract-chat/sdk";

/**
 * The roles every server starts with.
 *
 * Deny first: each role is given only what it needs, and anything not listed
 * is refused. Listed from most to least authority; the index is the starting
 * position, so the owner is always position 0.
 */
export interface IStandardRole {
  systemKey: IServerRoleSystemKey;
  name: string;
  color: string | null;
  serverPermissionMask: bigint;
  defaultChannelPermissionMask: bigint;
}

const MEMBER_CHANNEL_PERMISSIONS: ChannelPermission[] = [
  "view_channel",
  "send_messages",
  "upload_files",
  "add_reactions",
  "mention_roles",
  "use_slash_commands",
  "create_polls",
  "connect",
  "speak",
  "video",
  "stream",
  "use_soundboard",
];

const MODERATOR_SERVER_PERMISSIONS: ServerPermission[] = [
  "create_invites",
  "manage_members",
  "timeout_members",
  "ban_members",
  "manage_nicknames",
  "view_audit_log",
  "manage_soundboard",
];

export const STANDARD_ROLES: readonly IStandardRole[] = [
  {
    systemKey: "owner",
    name: "Owner",
    color: "#f1c40f",
    serverPermissionMask: combineServerPermissions("server_admin"),
    defaultChannelPermissionMask: ALL_CHANNEL_PERMISSIONS,
  },
  {
    systemKey: "admin",
    name: "Admin",
    color: "#e74c3c",
    serverPermissionMask: combineServerPermissions("server_admin"),
    defaultChannelPermissionMask: ALL_CHANNEL_PERMISSIONS,
  },
  {
    systemKey: "moderator",
    name: "Moderator",
    color: "#3498db",
    serverPermissionMask: combineServerPermissions(...MODERATOR_SERVER_PERMISSIONS),
    defaultChannelPermissionMask: combineChannelPermissions(
      ...MEMBER_CHANNEL_PERMISSIONS,
      "manage_messages",
      "manage_pins",
      "mention_everyone",
      "mute_members",
      "deafen_members",
      "move_members",
    ),
  },
  {
    systemKey: "member",
    name: "Member",
    color: null,
    serverPermissionMask: 0n,
    defaultChannelPermissionMask: combineChannelPermissions(...MEMBER_CHANNEL_PERMISSIONS),
  },
  {
    // can look and listen, nothing more
    systemKey: "guest",
    name: "Guest",
    color: "#95a5a6",
    serverPermissionMask: 0n,
    defaultChannelPermissionMask: combineChannelPermissions("view_channel", "connect"),
  },
];

/** the role new members are given */
export const DEFAULT_MEMBER_SYSTEM_KEY: IServerRoleSystemKey = "member";
