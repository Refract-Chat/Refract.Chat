## Permissions System

Server → user → role(s) → permissions. An action is permitted only if the user's effective bitmask includes the required flag. The bits are defined in `sdk/src/types/permissions.ts`.

```mermaid
flowchart LR
  user[User] --> member[Server member]
  user -->|"in a DM or group: fixed permissions"| private[Conversation]
  member -->|holds| role["Role: server permissions, channel defaults"]
  role -->|"allow, deny"| channel[Channel]
  role -->|"allow, deny"| category[Category]
  category -.->|copied to synced channels| channel
```

### Deny first

- Nothing is granted unless a role grants it. A member with no roles can see nothing in the server, and the server drops out of their list.
- Any role's explicit channel deny removes the permission, whatever another role allows.
- A private channel only uses defaults from roles on its access list, together with their channel overrides.
- The owner and anyone holding `server_admin` have every permission in every channel, private ones included.
- New permission bits start off. Custom roles only gain them when someone ticks them.

### Calculation

`PermissionService.computeServerChannelMasks(serverId, userIds, channels)` works out channel masks for any number of users and channels with batched queries. For each member:

1. no membership → 0; owner or `server_admin` → every channel permission
2. for each role: skip it on a private channel if it has no `ChannelServerRole` entry there; otherwise add `ServerRole.defaultChannelPermissionMask | ChannelServerRole.allowPermissionMask`
3. subtract every role's `ChannelServerRole.denyPermissionMask`

Server masks are the OR of `ServerRole.serverPermissionMask`, plus `server_admin` for the owner. `expandServerPermissions` (SDK) adds what `server_admin` and the superseded coarse bits imply, and `hasServerPermission` uses it, so every check agrees.

Timeouts and temporary voice access (a moderator move) are applied after the cache in `getUserChannelPermissions`, because both end on their own.

Masks are stored as hex strings; the SDK's `serializePermissions`, `deserializePermissions` and `parsePermissionMask` are shared by client and server.

### Private channels

`Channel.isPrivate` hides a server channel from every role not on its access list: the roles with a `ChannelServerRole` row for it.

- `accessRoleIds` on channel create or update replaces the list. Removing a role deletes its row, with any allow or deny it held.
- Choosing who can see a channel is a grant of access, so it needs `update_roles` as well as the channel permission. Roles above the caller's own cannot be added or removed.
- A role newly added to the list is allowed `view_channel` and `add_reactions`; its other permissions come from its defaults and overrides. Saving the list again keeps existing allows and denies.
- A channel the caller cannot see is reported as `channel_not_found` when they try to edit, delete or override it.

### Category permissions

A category has the same privacy, access list and per-role allow/deny rows (`CategoryServerRole`) as a channel. They are not read at permission time: `CategoryPermissionService.syncChannels` copies them onto every channel with `Channel.syncedWithCategory`, so checks only ever look at the channel.

- A channel created in a category without its own access list starts synced.
- Giving a synced channel its own override or access list, or moving it to another category, unsyncs it; `syncWithCategory: true` on channel update brings it back (needs `update_roles`).
- Deleting a category unsyncs its channels and removes its rows.

### Channel overrides

A role's `ChannelServerRole` row for a channel carries an allow and a deny mask. Editing them (`GET /role/:serverId/channel/:channelId/overrides`, `PATCH .../role/:roleId`) needs `update_roles`, a role below the editor's own, and only permissions the editor holds.

On a private channel (or category) the same row is the role's place on the access list, so an override cannot create one: the role must be on the list first (`409`). Clearing an override there keeps the row at `0`/`0`; elsewhere an empty row is removed.

Every path that could reveal a channel respects `view_channel`:

- channel lists, `SERVER_CHANNELS_UPDATED` and `CHANNEL_CREATED` are built per user; `GET /server/:id` and `SERVER_UPDATED` carry no channels
- `SocketService.emitToChannel` sends server-channel events only to members who can view the channel
- unread counts, pending urgent messages and mentions skip channels the user cannot view
- typing requires `view_channel`

Each channel in a list carries `permissions`, the requesting user's mask for it, and `accessRoleIds`. The client uses that mask rather than working one out from role defaults.

### Standard roles

Every server starts with these, in this order (`backend/src/lib/standardRoles.ts`). `ServerRole.systemKey` marks them.

| position | role      | server permissions                                                                                                              | channel defaults                                                                                                    |
| :------: | --------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
|    0     | Owner     | `server_admin`                                                                                                                  | all                                                                                                                 |
|    1     | Admin     | `server_admin`                                                                                                                  | all                                                                                                                 |
|    2     | Moderator | `create_invites`, `manage_members`, `timeout_members`, `ban_members`, `manage_nicknames`, `view_audit_log`, `manage_soundboard` | member set + `manage_messages`, `manage_pins`, `mention_everyone`, `mute_members`, `deafen_members`, `move_members` |
|    3     | Member    | none                                                                                                                            | view, send, upload, react, `mention_roles`, `use_slash_commands`, polls, connect, speak, video, stream, soundboard  |
|    4     | Guest     | none                                                                                                                            | `view_channel`, `connect` (look and listen)                                                                         |

New members get Member (`Server.defaultRoleId`); the creator gets Owner. The owner role follows ownership: it cannot be assigned, removed, deleted or have its permissions changed, only renamed and recoloured. The default role cannot be deleted. Role names are unique per server (`role_name_taken`).

### Hierarchy and grants

- Lower position = more authority. New roles are created at the bottom.
- The owner and instance admins manage every role except the owner role. Everyone else, admins included, manages only roles strictly below their own highest role: editing, deleting, assigning, reordering.
- Permissions added to a role must be ones the editor holds (`permission_not_held`). Bits a role already had may be cleared.
- Assigning a role also requires its permissions to be ones the caller holds, even when the role is below them, for any member, the caller included. Removing a role needs no such check.
- `ServerRoleService.getAuthority` works this out. The frontend mirrors it in `useRoleAuthority`, so the UI locks what the API would refuse.

### Gaining access

Unread counts start when a channel comes into view, not when the member joined the server. Any change that can reveal a channel runs through `ChannelReadService.applyAccessChange(serverId, userIds, change)`, which moves each newly visible channel's read position up to the moment of the change. New code that changes roles, masks, overrides or channel access must go through it too, or members will see a channel's history as unread. Read positions are dropped when a member leaves, so nothing from before a rejoin counts.

### Invalidation

- role assignment or removal, or a member leaving → `invalidateServerMember`
- role mask edit or delete → `invalidateRolePermissions` (every entry in the server)
- channel override, privacy or access-list change, or channel delete → `invalidateChannelPermissions`

Cached entries are keyed by revision tokens, and invalidators only replace a token, so a calculation started before a change writes where nothing reads. See [Permission caching](permission-caching.md).

### Server permissions

Append-only: never reorder or reuse a bit.

| bit | permission          | shown as                                                                       |
| :-: | ------------------- | ------------------------------------------------------------------------------ |
|  0  | `server_admin`      | Administrator: every permission, private channels included                     |
|  1  | `manage_server`     | Server: update                                                                 |
|  2  | `manage_channels`   | superseded; implies bits 10–12, and bits 10–12 together imply it               |
|  3  | `manage_roles`      | superseded; implies bits 13–16, and bits 13–16 together imply it               |
|  4  | `manage_members`    | Members: delete (kick)                                                         |
|  5  | `manage_invites`    | Invites: delete (see and revoke everyone's invite links, not just your own)    |
|  6  | `create_invites`    | Invites: create                                                                |
|  7  | `manage_emojis`     | not offered; emoji are instance-wide                                           |
|  8  | `timeout_members`   | action: timeout members                                                        |
|  9  | `ban_members`       | action: ban members; also lists bans, edits their notes and lifts them         |
| 10  | `create_channels`   | Channels: create (channels and categories)                                     |
| 11  | `update_channels`   | Channels: update (rename, reorder, move)                                       |
| 12  | `delete_channels`   | Channels: delete                                                               |
| 13  | `create_roles`      | Roles: create                                                                  |
| 14  | `update_roles`      | Roles: update (edit, reorder, channel overrides, private channel access lists) |
| 15  | `delete_roles`      | Roles: delete                                                                  |
| 16  | `assign_roles`      | Members: update (give and take away roles)                                     |
| 17  | `manage_nicknames`  | action: change other members' nicknames (below your own role)                  |
| 18  | `view_audit_log`    | action: view the audit log                                                     |
| 19  | `manage_badges`     | action: create the server's badges, and give them to members or take them away |
| 20  | `manage_soundboard` | action: add, rename and remove the server's soundboard sounds                  |
| 21  | `create_bots`       | action: create bots and manage bots you created                                |
| 22  | `create_events`     | Calendar events: create                                                        |
| 23  | `update_events`     | Calendar events: update                                                        |
| 24  | `delete_events`     | Calendar events: delete                                                        |

### Channel permissions

Role defaults can be overridden per channel.

| bit | permission           | shown as                                            | channels |
| :-: | -------------------- | --------------------------------------------------- | -------- |
|  0  | `view_channel`       | Channels: read                                      | ALL      |
|  1  | `send_messages`      | Messages: create                                    | TEXT     |
|  2  | `upload_files`       | Attachments: create                                 | TEXT     |
|  3  | `manage_messages`    | Messages: delete others'                            | TEXT     |
|  4  | `manage_pins`        | Pins: create and delete                             | TEXT     |
|  5  | `connect`            | action: connect (join and listen)                   | VOICE    |
|  6  | `speak`              | action: speak                                       | VOICE    |
|  7  | `video`              | action: video                                       | VOICE    |
|  8  | `stream`             | action: share screen                                | VOICE    |
|  9  | `mute_members`       | action: mute members                                | VOICE    |
| 10  | `deafen_members`     | action: deafen members                              | VOICE    |
| 11  | `move_members`       | action: move and disconnect members                 | VOICE    |
| 12  | `add_reactions`      | Reactions: create                                   | TEXT     |
| 13  | `mention_everyone`   | action: @everyone and @channel notify               | TEXT     |
| 14  | `mention_roles`      | action: @role notifies                              | TEXT     |
| 15  | `use_slash_commands` | action: `/!` urgent messages and `/buzz`            | TEXT     |
| 16  | `use_soundboard`     | action: play soundboard sounds (also needs `speak`) | VOICE    |
| 17  | `create_polls`       | action: post polls (also needs `send_messages`)     | TEXT     |

Voting in a poll needs `add_reactions`, like any other response to a message, so an announcements channel that denies sending can still be polled. Without `mention_everyone` or `mention_roles` the message still sends, but those mentions notify nobody. Direct messages have no roles; everyone in one may mention everyone and use commands.

The role editor's layout lives in the SDK (`permissionCatalog.ts`): each permission is a create, read, update or delete cell of a resource, or an action in a group. An SDK test fails if an enforced permission is missing from it.

### Server bots

Server Settings → Bots creates a bot: its own user (`User.isBot`) and a `ServerBot` record belonging to one server. Owners and server administrators manage every bot; members with `create_bots` manage their own. Bots can't be invited, messaged privately, befriended or given ownership. The code is `backend/src/services/serverBot.ts` and `botAccess.ts`.

**What a bot may do** is the intersection of its roles and channel permissions, its chosen privilege ceiling, what bots support, and the current permissions of the person who approved it (`authorizedBy`). Channel denies and private access lists still apply. Bots support `view_audit_log` and the channel permissions in `BOT_CHANNEL_PERMISSION_KEYS` (`sdk/src/types/permissions.ts`), never administration. A bot's roles must be below the editor's highest role and grant no more channel access than the editor has.

**The approver:** `createdBy` never changes; `authorizedBy` is whoever last approved, enabled or rotated the token. If the approver leaves the server, is banned or timed out, loses `create_bots` or is deleted, their bots are suspended; losing channel access removes it from their bots too. An administrator recovers a bot by rotating its token under their own authority.

**Tokens:** one active token per bot, lasting `servers.botTokenDays` (90 days by default), shown only when created or rotated, and stored as a SHA-256 hash. It can't be exchanged for a person's session. Disabling or deleting a bot revokes it, and enabling needs a new token. Deleting a bot keeps its identity and messages; deleting its server revokes every bot credential.

**What the API lets a bot reach:** server, role and channel reads, and text-channel messaging, search, pins, reactions, polls and uploads (bound to the channel given), and voice in that server's channels. Everything else is refused by default, including account, direct message, federation and administration routes.

**Limits:** 50 bots per server and 10 per creator by default (`servers.botsPerServer`, `servers.botsPerCreator`). Requests, uploads, voice joins and socket traffic have per-bot and per-server rate limits in Redis (`botRateLimit.ts`); if Redis is down, bot requests are refused.

**Sockets and voice:** bot sockets never join people's rooms or general broadcasts, only approved channel events, checked live. Rotating, disabling or deleting a bot disconnects it. In voice, bots take the human path (see [voice authorisation](../voice-authorization.md)) and can't publish data or change participant metadata.
