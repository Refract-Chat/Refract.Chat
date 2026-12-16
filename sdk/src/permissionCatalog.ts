import type { ChannelPermission, ServerPermission } from "./types/permissions.js";

/**
 * How permissions are presented to people editing a role.
 *
 * The bits themselves live in `types/permissions.ts`. This describes them as
 * either a create/read/update/delete cell of a resource, or an action a member
 * may perform. A cell can come from either scope: the "Channels" row, for
 * example, takes create/update/delete from the server mask and read from the
 * default channel mask.
 *
 * Permissions that are not listed here are never offered: the superseded
 * `manage_channels`/`manage_roles`, and `manage_emojis`, which nothing
 * enforces yet.
 */

export type PermissionVerb = "create" | "read" | "update" | "delete";
export const PERMISSION_VERBS: readonly PermissionVerb[] = ["create", "read", "update", "delete"];

export type PermissionScope = "server" | "channel";

export type IPermissionRef = { scope: "server"; key: ServerPermission } | { scope: "channel"; key: ChannelPermission };

export interface IPermissionResource {
  id: string;
  label: string;
  description: string;
  /** shown in the read column when reading needs no permission of its own */
  readNote?: string;
}

export interface IPermissionCell {
  permission: IPermissionRef;
  resource: string;
  /** more than one verb means one toggle spanning those columns */
  verbs: PermissionVerb[];
  label: string;
  description: string;
}

export type PermissionActionGroup = "Administration" | "Moderation" | "Messaging" | "Voice";

export interface IPermissionAction {
  permission: IPermissionRef;
  group: PermissionActionGroup;
  label: string;
  description: string;
  /** grants enough to undo every other restriction */
  dangerous?: boolean;
}

export type PermissionChannelKind = "all" | "text" | "voice";

/**
 * The kind of channel each channel permission means anything in, so a
 * channel's own overrides only offer what applies to it: nobody needs to allow
 * speaking in a text channel.
 */
export const CHANNEL_PERMISSION_KINDS: Readonly<Record<ChannelPermission, PermissionChannelKind>> = {
  view_channel: "all",
  send_messages: "text",
  upload_files: "text",
  manage_messages: "text",
  manage_pins: "text",
  connect: "voice",
  speak: "voice",
  video: "voice",
  stream: "voice",
  mute_members: "voice",
  deafen_members: "voice",
  move_members: "voice",
  add_reactions: "text",
  mention_everyone: "text",
  mention_roles: "text",
  use_slash_commands: "text",
  use_soundboard: "voice",
  create_polls: "text",
};

/** the channel permissions that apply to a kind of channel, in catalog order */
export function channelPermissionsFor(kind: "text" | "voice"): ChannelPermission[] {
  return (Object.keys(CHANNEL_PERMISSION_KINDS) as ChannelPermission[]).filter(
    (permission) => CHANNEL_PERMISSION_KINDS[permission] === "all" || CHANNEL_PERMISSION_KINDS[permission] === kind,
  );
}

/** how the role editor labels a channel permission, for reuse wherever one is shown alone */
export function channelPermissionLabel(permission: ChannelPermission): { label: string; description: string } {
  const entry =
    PERMISSION_CELLS.find((cell) => cell.permission.scope === "channel" && cell.permission.key === permission) ??
    PERMISSION_ACTIONS.find((action) => action.permission.scope === "channel" && action.permission.key === permission);
  return entry ? { label: entry.label, description: entry.description } : { label: permission, description: "" };
}

const server = (key: ServerPermission): IPermissionRef => ({ scope: "server", key });
const channel = (key: ChannelPermission): IPermissionRef => ({ scope: "channel", key });

export const PERMISSION_RESOURCES: readonly IPermissionResource[] = [
  {
    id: "server",
    label: "Server",
    description: "Name, description, icon and banner",
    readNote: "Everyone",
  },
  { id: "channels", label: "Channels", description: "Channels and categories" },
  { id: "roles", label: "Roles", description: "Roles and what they allow", readNote: "Everyone" },
  { id: "members", label: "Members", description: "Who is in the server", readNote: "Everyone" },
  { id: "invites", label: "Invites", description: "Adding people to the server" },
  { id: "messages", label: "Messages", description: "Text in channels", readNote: "With channel" },
  { id: "attachments", label: "Attachments", description: "Files sent with messages", readNote: "With channel" },
  { id: "reactions", label: "Reactions", description: "Emoji reactions on messages", readNote: "With channel" },
  { id: "pins", label: "Pins", description: "Pinned messages", readNote: "With channel" },
  {
    id: "events",
    label: "Calendar events",
    description: "Events in the server's shared calendar",
    readNote: "Everyone",
  },
];

export const PERMISSION_CELLS: readonly IPermissionCell[] = [
  {
    permission: server("create_events"),
    resource: "events",
    verbs: ["create"],
    label: "Create calendar events",
    description: "Add events to the server's calendar and tag attendees.",
  },
  {
    permission: server("update_events"),
    resource: "events",
    verbs: ["update"],
    label: "Edit calendar events",
    description: "Change event details, times and attendees in the server's calendar.",
  },
  {
    permission: server("delete_events"),
    resource: "events",
    verbs: ["delete"],
    label: "Delete calendar events",
    description: "Delete events from the server's calendar.",
  },
  {
    permission: server("manage_server"),
    resource: "server",
    verbs: ["update"],
    label: "Edit server",
    description: "Change the server's name, description, icon and banner.",
  },

  {
    permission: server("create_channels"),
    resource: "channels",
    verbs: ["create"],
    label: "Create channels",
    description: "Add channels and categories.",
  },
  {
    permission: channel("view_channel"),
    resource: "channels",
    verbs: ["read"],
    label: "View channels",
    description: "See channels and read their history. Private channels also need the role on their access list.",
  },
  {
    permission: server("update_channels"),
    resource: "channels",
    verbs: ["update"],
    label: "Edit channels",
    description: "Rename, reorder and move channels and categories.",
  },
  {
    permission: server("delete_channels"),
    resource: "channels",
    verbs: ["delete"],
    label: "Delete channels",
    description: "Delete channels and categories, with their messages.",
  },

  {
    permission: server("create_roles"),
    resource: "roles",
    verbs: ["create"],
    label: "Create roles",
    description: "Add roles. A new role can only include permissions you have.",
  },
  {
    permission: server("update_roles"),
    resource: "roles",
    verbs: ["update"],
    label: "Edit roles",
    description: "Change roles below your own, reorder them, and set who can see private channels.",
  },
  {
    permission: server("delete_roles"),
    resource: "roles",
    verbs: ["delete"],
    label: "Delete roles",
    description: "Delete roles below your own.",
  },

  {
    permission: server("assign_roles"),
    resource: "members",
    verbs: ["update"],
    label: "Assign roles",
    description: "Give members roles below your own, or take them away.",
  },
  {
    permission: server("manage_members"),
    resource: "members",
    verbs: ["delete"],
    label: "Kick members",
    description: "Remove members from the server. They can rejoin with a new invite.",
  },

  {
    permission: server("create_invites"),
    resource: "invites",
    verbs: ["create"],
    label: "Invite people",
    description: "Add people to the server, and make invite links. Everyone can revoke their own links.",
  },
  {
    permission: server("manage_invites"),
    resource: "invites",
    verbs: ["delete"],
    label: "Manage invite links",
    description: "See and revoke invite links other people made.",
  },

  {
    permission: channel("send_messages"),
    resource: "messages",
    verbs: ["create"],
    label: "Send messages",
    description: "Post messages. Everyone can edit and delete their own.",
  },
  {
    permission: channel("manage_messages"),
    resource: "messages",
    verbs: ["delete"],
    label: "Delete others' messages",
    description: "Remove messages sent by other members.",
  },

  {
    permission: channel("upload_files"),
    resource: "attachments",
    verbs: ["create"],
    label: "Upload files",
    description: "Attach files and images to messages.",
  },

  {
    permission: channel("add_reactions"),
    resource: "reactions",
    verbs: ["create"],
    label: "Add reactions",
    description: "React to messages and vote in polls. Everyone can remove their own reactions and votes.",
  },

  {
    permission: channel("manage_pins"),
    resource: "pins",
    verbs: ["create", "delete"],
    label: "Pin and unpin",
    description: "Pin messages to a channel and unpin them.",
  },
];

export const PERMISSION_ACTION_GROUPS: readonly PermissionActionGroup[] = [
  "Administration",
  "Moderation",
  "Messaging",
  "Voice",
];

export const PERMISSION_ACTIONS: readonly IPermissionAction[] = [
  {
    permission: server("create_bots"),
    group: "Administration",
    label: "Create bots",
    description: "Create server bots and manage your own bots and tokens. Bot access is limited by your authority.",
    dangerous: true,
  },
  {
    permission: server("server_admin"),
    group: "Administration",
    label: "Administrator",
    description: "Every permission in every channel, including private ones. Only give this to people you trust.",
    dangerous: true,
  },
  {
    permission: server("view_audit_log"),
    group: "Administration",
    label: "View audit log",
    description: "See who banned people, changed roles, and changed or deleted channels.",
  },
  {
    permission: server("manage_badges"),
    group: "Administration",
    label: "Manage badges",
    description: "Create this server's badges, and give them to members or take them away.",
  },
  {
    permission: server("manage_soundboard"),
    group: "Administration",
    label: "Manage soundboard",
    description: "Add, rename and remove this server's soundboard sounds.",
  },

  {
    permission: server("timeout_members"),
    group: "Moderation",
    label: "Timeout members",
    description: "Stop a member sending, reacting or joining voice for a while.",
  },
  {
    permission: server("ban_members"),
    group: "Moderation",
    label: "Ban members",
    description: "Remove a member and stop them rejoining, ban someone by ID, and lift bans.",
  },
  {
    permission: server("manage_nicknames"),
    group: "Moderation",
    label: "Manage nicknames",
    description: "Change other members' nicknames here. Everyone can change their own.",
  },
  {
    permission: channel("mute_members"),
    group: "Moderation",
    label: "Mute members",
    description: "Mute other members in voice channels.",
  },
  {
    permission: channel("deafen_members"),
    group: "Moderation",
    label: "Deafen members",
    description: "Deafen other members in voice channels.",
  },
  {
    permission: channel("move_members"),
    group: "Moderation",
    label: "Move members",
    description: "Drag members between voice channels, or disconnect them.",
  },

  {
    permission: channel("mention_everyone"),
    group: "Messaging",
    label: "Mention @everyone",
    description: "Notify everyone who can see the channel with @everyone or @channel.",
  },
  {
    permission: channel("mention_roles"),
    group: "Messaging",
    label: "Mention roles",
    description: "Notify every member of a role with @role.",
  },
  {
    permission: channel("use_slash_commands"),
    group: "Messaging",
    label: "Use slash commands",
    description: "Send urgent messages with /! and use other commands.",
  },
  {
    permission: channel("create_polls"),
    group: "Messaging",
    label: "Create polls",
    description: "Post polls for others to vote on. Also needs Send messages; voting needs Add reactions.",
  },

  {
    permission: channel("connect"),
    group: "Voice",
    label: "Connect",
    description: "Join voice channels and listen.",
  },
  {
    permission: channel("speak"),
    group: "Voice",
    label: "Speak",
    description: "Use a microphone in voice channels.",
  },
  {
    permission: channel("use_soundboard"),
    group: "Voice",
    label: "Use soundboard",
    description: "Play soundboard sounds into voice channels. Also needs Speak.",
  },
  {
    permission: channel("video"),
    group: "Voice",
    label: "Video",
    description: "Turn on a camera in voice channels.",
  },
  {
    permission: channel("stream"),
    group: "Voice",
    label: "Share screen",
    description: "Share a screen in voice channels.",
  },
];
