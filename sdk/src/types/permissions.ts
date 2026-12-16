//// WARNING - DO NOT CHANGE EXISTING
//// ONLY APPEND NEW PERMISSIONS TO THE END OF THE LIST
export const serverPermissions = {
  server_admin: 1n << 0n,
  manage_server: 1n << 1n,
  // superseded by create/update/delete_channels, still honoured (see impliedServerPermissions)
  manage_channels: 1n << 2n,
  // superseded by create/update/delete/assign_roles, still honoured (see impliedServerPermissions)
  manage_roles: 1n << 3n,
  manage_members: 1n << 4n,
  manage_invites: 1n << 5n,
  create_invites: 1n << 6n,
  manage_emojis: 1n << 7n,
  timeout_members: 1n << 8n,
  ban_members: 1n << 9n,

  create_channels: 1n << 10n,
  update_channels: 1n << 11n,
  delete_channels: 1n << 12n,

  create_roles: 1n << 13n,
  update_roles: 1n << 14n,
  delete_roles: 1n << 15n,
  assign_roles: 1n << 16n,

  // change other members' nicknames; everyone may change their own
  manage_nicknames: 1n << 17n,
  view_audit_log: 1n << 18n,

  // create the server's badges, and give them to members or take them away
  manage_badges: 1n << 19n,

  // add, rename and remove the server's soundboard sounds
  manage_soundboard: 1n << 20n,
  // create and manage your own server-scoped bots; administrators manage all bots
  create_bots: 1n << 21n,
  create_events: 1n << 22n,
  update_events: 1n << 23n,
  delete_events: 1n << 24n,
} as const;

export type ServerPermission = keyof typeof serverPermissions;

//// WARNING - DO NOT CHANGE EXISTING
//// ONLY APPEND NEW PERMISSIONS TO THE END OF THE LIST
export const channelPermissions = {
  view_channel: 1n << 0n,

  send_messages: 1n << 1n,
  upload_files: 1n << 2n,
  manage_messages: 1n << 3n,
  manage_pins: 1n << 4n,

  connect: 1n << 5n,
  speak: 1n << 6n,
  video: 1n << 7n,
  stream: 1n << 8n,

  mute_members: 1n << 9n,
  deafen_members: 1n << 10n,
  move_members: 1n << 11n,

  add_reactions: 1n << 12n,

  // @everyone and @channel
  mention_everyone: 1n << 13n,
  mention_roles: 1n << 14n,
  // `/!` urgent messages and `/buzz`
  use_slash_commands: 1n << 15n,

  // play soundboard sounds into a voice call; also needs `speak`
  use_soundboard: 1n << 16n,

  // post polls; also needs `send_messages`. Voting needs `add_reactions`
  create_polls: 1n << 17n,
} as const;

export type ChannelPermission = keyof typeof channelPermissions;

/** Channel actions suspended while a server member is timed out. */
export const TIMEOUT_DENIED_CHANNEL_PERMISSIONS: readonly ChannelPermission[] = [
  "send_messages",
  "add_reactions",
  "upload_files",
  "connect",
  "speak",
  "video",
  "stream",
  "use_soundboard",
  "create_polls",
];

/**
 * Coarse permissions that predate the create/update/delete split.
 *
 * Roles saved before the split still carry them, so holding one still grants
 * everything it used to. New roles are written with the fine-grained bits only
 * (see normalizeServerPermissions).
 */
export const impliedServerPermissions: Partial<Record<ServerPermission, readonly ServerPermission[]>> = {
  manage_channels: ["create_channels", "update_channels", "delete_channels"],
  manage_roles: ["create_roles", "update_roles", "delete_roles", "assign_roles"],
};

export const ALL_SERVER_PERMISSIONS: bigint = Object.values(serverPermissions).reduce((mask, bit) => mask | bit, 0n);
export const ALL_CHANNEL_PERMISSIONS: bigint = Object.values(channelPermissions).reduce((mask, bit) => mask | bit, 0n);

/** Explicit capabilities supported by server-scoped bot authentication. Never grant administration. */
export const BOT_ALLOWED_SERVER_PERMISSIONS = serverPermissions.view_audit_log;
export const BOT_CHANNEL_PERMISSION_KEYS = [
  "view_channel",
  "send_messages",
  "manage_messages",
  "manage_pins",
  "add_reactions",
  "mention_everyone",
  "mention_roles",
  "create_polls",
  "upload_files",
  "connect",
  "speak",
  "video",
  "stream",
] as const satisfies readonly ChannelPermission[];
export const BOT_ALLOWED_CHANNEL_PERMISSIONS = BOT_CHANNEL_PERMISSION_KEYS.reduce(
  (mask, key) => mask | channelPermissions[key],
  0n,
);

/**
 * The standard roles every server is created with.
 *
 * Ordered from most to least authority; that order is also their starting
 * position. `owner` follows `Server.createdBy` and is never assigned by hand.
 */
export const SYSTEM_ROLE_KEYS = ["owner", "admin", "moderator", "member", "guest"] as const;
export type IServerRoleSystemKey = (typeof SYSTEM_ROLE_KEYS)[number];
