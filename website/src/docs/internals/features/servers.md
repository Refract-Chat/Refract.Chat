# Servers

Roles, channels, joining, and moderation in a server. The permission model itself is in [Permissions](../backend/permissions.md).

## Roles and channels

- **Standard roles.** Every server has Owner, Admin, Moderator, Member and Guest (`ServerRole.systemKey`). The creator holds Owner, and new members get the default role. Below the owner, people manage only roles lower than their own highest, and grant only permissions they hold.
- **Private channels** are hidden from every role not on their access list. Categories have access lists and overrides of their own, which the channels in them follow.
- **Channel order** is saved for everyone (`PUT /api/v1/channel/server/:serverId/layout`, with `update_channels`). The sidebar, Server Settings and the mobile app show one order, from the SDK's `arrangeServerChannels`.
- **Slow mode** in a text channel (up to 6 hours) and a **user limit** in a voice channel (up to 99). `manage_messages` skips slow mode; `move_members` skips the limit.
- **18+ channels** (`isNsfw`) ask each person to agree before showing their content or joining their call, unless they've chosen **Always show 18+ channels** (the `alwaysShowNsfwChannels` preference).
- **Welcome messages**: a server can name one text channel (`welcomeChannelId`) where joining members are greeted by a system message (`member_joined`, `backend/src/services/serverWelcome.ts`).

## Joining

- **Invite links** have an optional expiry and use limit, and a 10-character code opened at `/invite/:code` (`backend/src/services/inviteLink.ts`). Anyone with a link can join, friend or not. People see their own links; `manage_invites` sees and revokes everyone's.
- **Inviting a friend** (`create_invites`) sends them a direct message with a new link for one use, good for 7 days (`sendInvite` in the SDK). Any invite link in a message is drawn as a card with a join button. One to an instance you have no server or friend on is looked up only when you ask, since that tells the instance who did.
- Nobody is put in a server without choosing to join, except into the instance's default server when they sign up (`servers.joinDefault`).

## Owning and leaving

- **Nicknames** per server, up to 32 characters. People set their own; `manage_nicknames` sets someone else's in a lower role. The app shows names through one hook, `useDisplayName`.
- **Transferring ownership** is the owner's. The new owner gets Owner, and the old one keeps Admin.
- **The owner leaving deletes the server**, unless they transfer it first. Deleting removes everything it holds, including unshared uploads, and ends its calls (`backend/src/services/serverDeletion.ts`).

## Moderation

Moderators can't act on themselves or the owner, and only the owner can act on an admin (`backend/src/services/moderation.ts`).

| Action     | Needs             | What it does                                                                                                                                                             |
| ---------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Timeout    | `timeout_members` | Until a deadline, the member can't send, react, upload or speak, and leaves any call in the server                                                                       |
| Disconnect | `move_members`    | Removes the member from a call; they can rejoin                                                                                                                          |
| Ban        | `ban_members`     | Removes them and refuses them back, permanently or for a while, a member or anyone named by GUID. It can hide their messages from up to the last 30 days, or all of them |

- A message sent with any of these reaches the person as a notice they must acknowledge, even if they were offline.
- Hidden messages show as a placeholder anyone can reveal. Lifting a ban can show them again.
- **The audit log** (`view_audit_log`) records moderation, role, channel, nickname, ownership and invite-link changes (`backend/src/services/auditLog.ts`).
