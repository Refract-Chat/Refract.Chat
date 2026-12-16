import {
  serverPermissions,
  ServerPermission,
  channelPermissions,
  ChannelPermission,
  impliedServerPermissions,
  ALL_SERVER_PERMISSIONS,
} from "./types/permissions.js";

/**
 * combines multiple server permission keys using bitwise OR
 */
export function combineServerPermissions(...permissionKeys: ServerPermission[]): bigint {
  return permissionKeys.reduce((mask: bigint, key: ServerPermission) => {
    return mask | serverPermissions[key];
  }, 0n);
}

/**
 * combines multiple channel permission keys using bitwise OR
 */
export function combineChannelPermissions(...permissionKeys: ChannelPermission[]): bigint {
  return permissionKeys.reduce((mask: bigint, key: ChannelPermission) => {
    return mask | channelPermissions[key];
  }, 0n);
}

/**
 * merges allow and deny permission bitmasks. Deny always overrides allow.
 */
export function mergeAllowDenyPermissions(allow: bigint, deny: bigint): bigint {
  // remove denied bits from allow
  return allow & ~deny;
}

/**
 * What a server mask actually grants: `server_admin` grants every permission,
 * and a superseded coarse bit grants the fine-grained ones it was split into.
 * The reverse holds too - all of the fine-grained bits together count as the
 * coarse one - so code that still asks for `manage_channels` gets an answer
 * that matches what the member can do.
 */
export function expandServerPermissions(mask: bigint): bigint {
  if ((mask & serverPermissions.server_admin) === serverPermissions.server_admin) {
    return ALL_SERVER_PERMISSIONS;
  }

  let expanded = mask;
  for (const [legacy, implied] of Object.entries(impliedServerPermissions)) {
    const legacyBit = serverPermissions[legacy as ServerPermission];
    const impliedBits = combineServerPermissions(...(implied ?? []));
    if ((mask & legacyBit) === legacyBit) expanded |= impliedBits;
    if ((mask & impliedBits) === impliedBits) expanded |= legacyBit;
  }
  return expanded;
}

/**
 * The form a server mask is stored in: superseded coarse bits are replaced by
 * the fine-grained bits they imply, so what is saved is what the editor shows.
 */
export function normalizeServerPermissions(mask: bigint): bigint {
  let normalized = mask;
  for (const [legacy, implied] of Object.entries(impliedServerPermissions)) {
    const legacyBit = serverPermissions[legacy as ServerPermission];
    if ((mask & legacyBit) !== legacyBit) continue;
    normalized = (normalized & ~legacyBit) | combineServerPermissions(...(implied ?? []));
  }
  return normalized;
}

/**
 * checks if a specific server permission is granted by the merged bitmask,
 * counting what `server_admin` and superseded bits imply
 */
export function hasServerPermission(merged: bigint, permission: ServerPermission): boolean {
  const required = serverPermissions[permission];
  return (expandServerPermissions(merged) & required) === required;
}

/**
 * true when the mask grants at least one of the given server permissions
 */
export function hasAnyServerPermission(merged: bigint, ...permissions: ServerPermission[]): boolean {
  return permissions.some((permission) => hasServerPermission(merged, permission));
}

/**
 * checks if a specific channel permission is present in the merged bitmask
 */
export function hasChannelPermission(merged: bigint, permission: ChannelPermission): boolean {
  return (merged & channelPermissions[permission]) === channelPermissions[permission];
}

/**
 * What everyone in a direct message or group chat may do. Conversations have
 * no roles, so everyone in one can mention everyone else, use the slash
 * commands (buzz is conversation-only), pin messages, and share their camera
 * and screen in its calls.
 */
const PRIVATE_CHANNEL_MEMBER_PERMISSIONS: ChannelPermission[] = [
  "view_channel",
  "send_messages",
  "upload_files",
  "add_reactions",
  "manage_pins",
  "connect",
  "speak",
  "video",
  "stream",
  "mention_everyone",
  "use_slash_commands",
  "create_polls",
];

/** The conversation's creator can also tidy it up. */
const PRIVATE_CHANNEL_ADMIN_PERMISSIONS: ChannelPermission[] = [
  ...PRIVATE_CHANNEL_MEMBER_PERMISSIONS,
  "manage_messages",
];

/**
 * A conversation's fixed permissions by membership role (`ADMIN` for whoever
 * started it, `MEMBER` for everyone else), the same for the server enforcing
 * them and the clients deciding what to offer. Anything else is nothing.
 */
export function privateChannelPermissions(role: string | null | undefined): bigint {
  if (role === "ADMIN") return combineChannelPermissions(...PRIVATE_CHANNEL_ADMIN_PERMISSIONS);
  if (role === "MEMBER") return combineChannelPermissions(...PRIVATE_CHANNEL_MEMBER_PERMISSIONS);
  return 0n;
}

/**
 * helper functions and types for handling serialization and deserialization of permissions
 */
export function serializePermissions(mask: bigint): string {
  return mask.toString(16);
}

export function deserializePermissions(hex: string): bigint {
  return BigInt("0x" + hex);
}

/**
 * Read a stored mask however it arrives: a hex string (the stored form), a
 * `0x` string, a bigint, a number, or nothing at all.
 */
export function parsePermissionMask(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value !== "string") return 0n;

  const trimmed = value.trim();
  if (!trimmed) return 0n;
  try {
    return BigInt(/^0x/i.test(trimmed) ? trimmed : `0x${trimmed}`);
  } catch {
    return 0n;
  }
}
