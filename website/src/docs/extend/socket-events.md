# Socket events

The real-time connection is Socket.IO at `/api/socket.io`. Event names are `SocketEventType` in `sdk/src/types/socket.ts`.

## Connecting

Send the session token in `auth.token` when connecting; there is no separate authenticate event.

```js
import { io } from "socket.io-client";

const socket = io("https://your-host", {
  path: "/api/socket.io",
  auth: { token: jwtToken },
});
```

## Client to server

| Event           | Payload                                                                                                                               | Ack                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `typing:start`  | `{ channelId: number }`                                                                                                               | `{ success: true }` or `{ error: string }` |
| `typing:stop`   | `{ channelId: number }`                                                                                                               | `{ success: true }` or `{ error: string }` |
| `activity:send` | `{ channelId, sessionId, data, to? }`: an activity's message for the others in it; JSON of at most 16 KiB, about 20 a second          | `{ success: true }` or `{ error: string }` |
| `client:active` | `{ idleMs, foreground? }`: elapsed time since input and whether this client is in the foreground. Older clients may omit the payload. | none                                       |

A mobile client also sends `auth.mobilePlatform` (`ios` or `android`), which decides the device badge shown beside someone's status.

## Server to client

| Event                                 | Core Payload                                                                                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user:status`                         | `{ userId, activeStatus, mobilePlatform, statusMessage, statusEmoji, timestamp }`                                                                          |
| `user:update`                         | `{ user }`                                                                                                                                                 |
| `user:profile:updated`                | `{ userId, user }`: public fields after a profile change; refetch any open profile                                                                         |
| `user:badges:changed`                 | `{ userId }`: a badge given, taken away or hidden                                                                                                          |
| `badge:updated`                       | `{ badgeId, serverId, deleted }`: a badge redrawn or deleted                                                                                               |
| `badge:awarded`                       | `{ badge }` to the holder: a badge newly given, by hand or rule; show "badge unlocked", then mark it seen                                                  |
| `server:soundboard:updated`           | `{ serverId, sounds }`: a server's soundboard changed; the whole list, to its members                                                                      |
| `friend:request`                      | `{ friendshipId, initiator }`                                                                                                                              |
| `friend:accept`                       | `{ friendshipId, friend }`                                                                                                                                 |
| `friend:remove`                       | `{ friendshipId, removerId? }`                                                                                                                             |
| `server:updated`                      | `{ server }`: the server's details, without its members                                                                                                    |
| `server:roles:updated`                | `{ serverId, roles }`: every role, after one was created, edited, deleted or moved; to every member                                                        |
| `server:member:roles:updated`         | `{ serverId, members: [{ userId, roles }] }`: these members' roles as they now stand; to every member                                                      |
| `server:user:permissions:changed`     | `{ serverId, visible }`: your access may have changed; `visible` false means the server no longer shows for you. Only to the members it may concern        |
| `server:member:joined`                | `{ serverId, member, user }`                                                                                                                               |
| `server:member:left`                  | `{ serverId, userId }`                                                                                                                                     |
| `server:joined`                       | `{ server }`                                                                                                                                               |
| `server:channels:updated`             | `{ serverId, channels, categories }`                                                                                                                       |
| `channel:private:created`             | `{ channel }`: a private channel you are now in, or one people were added to (its new member list)                                                         |
| `activity:session:updated`            | `{ channelId, session }`: a call's activity started, was joined or left, or ended (`null`); to everyone who can see the channel                            |
| `activity:message`                    | `{ channelId, sessionId, fromUserId, data }`: what another copy of the activity sent; to the others in the session only                                    |
| `channel:created`                     | `{ serverId, channel }`                                                                                                                                    |
| `channel:member:left`                 | `{ channelId, userId }`                                                                                                                                    |
| `channel:typing`                      | `{ channelId, typing, timestamp }`                                                                                                                         |
| `channel:message:added`               | `{ message }`                                                                                                                                              |
| `channel:message:updated`             | `{ messageId, content, isEdited, editedAt }`                                                                                                               |
| `channel:message:deleted`             | `{ messageId, channelId }`                                                                                                                                 |
| `channel:message:pinned`              | `{ messageId, channelId, pinnedBy, pinnedAt }`                                                                                                             |
| `channel:message:unpinned`            | `{ messageId, channelId }`                                                                                                                                 |
| `channel:message:poll:updated`        | `{ channelId, messageId, options: [{ id, votes }], totalVoters, endsAt, myOptionIds? }`: tallies only; `myOptionIds` goes to the voter's own devices alone |
| `channel:read:state:updated`          | `{ channelId, userId, unreadCount, lastReadAt }`                                                                                                           |
| `channel:room:started`                | `{ channelId, channelGuid }`                                                                                                                               |
| `channel:room:finished`               | `{ channelId, channelGuid }`                                                                                                                               |
| `channel:participant:joined`          | `{ channelId, channelGuid, user, channelLive }`                                                                                                            |
| `channel:participant:left`            | `{ channelId, channelGuid, userId, userGuid, channelLive }`                                                                                                |
| `channel:user:audio:start`            | `{ channelId, channelGuid, userId, userGuid, streamType, channelLive }`                                                                                    |
| `channel:user:audio:stop`             | `{ channelId, channelGuid, userId, userGuid, streamType, channelLive }`                                                                                    |
| `channel:user:webcam:start`           | `{ channelId, channelGuid, userId, userGuid, streamType, channelLive }`                                                                                    |
| `channel:user:webcam:stop`            | `{ channelId, channelGuid, userId, userGuid, streamType, channelLive }`                                                                                    |
| `channel:user:screen:start`           | `{ channelId, channelGuid, userId, userGuid, streamType, channelLive }`                                                                                    |
| `channel:user:screen:stop`            | `{ channelId, channelGuid, userId, userGuid, streamType, channelLive }`                                                                                    |
| `server:deleted`                      | `{ serverId, serverName, deletedBy }`: to everyone who was in it                                                                                           |
| `server:member:updated`               | `{ serverId, userId, nickname }`: a nickname changed                                                                                                       |
| `server:member:timeout:updated`       | A member was timed out, or their timeout lifted                                                                                                            |
| `server:calendar:updated`             | `{ serverId, eventId, change }`: an event was created, changed or deleted                                                                                  |
| `calendar:read:updated`               | `{ serverId, … }`: your unseen-event count changed on another device                                                                                       |
| `calendar:reminder`                   | A reminder is due, to the attendee                                                                                                                         |
| `calendar:reminders:updated`          | `{ reminderId }`: snoozed or dismissed on another device                                                                                                   |
| `calendar:invitations:updated`        | `{ invitationId, … }`: your invitations, or a response, changed                                                                                            |
| `channel:private:visibility:changed`  | `{ channelId, … }`: you hid, showed or deleted a direct message; to your own devices                                                                       |
| `channel:message:reaction:added`      | `{ channelId, messageId, userId, emojiKey, user, emoji, customEmojiId }`                                                                                   |
| `channel:message:reaction:removed`    | `{ channelId, messageId, userId, emojiKey }`                                                                                                               |
| `channel:message:invite:updated`      | A server invite card was accepted, declined or voided                                                                                                      |
| `channel:messages:visibility:changed` | `{ channelId, authorId, since, hiddenReason }`: someone's messages were hidden by a ban, or shown again                                                    |
| `channel:buzz`                        | `{ channelId, channelGuid, sender }`: `/buzz`, to the other members                                                                                        |
| `channel:call:ringing`                | `{ channelId, channelGuid, caller }`: someone started a call in a private conversation                                                                     |
| `channel:call:cancelled`              | `{ channelId, channelGuid, callerId }`: the caller gave up before anyone answered                                                                          |
| `channel:live:updated`                | Who is in a call, and what they share, re-read from the voice server                                                                                       |
| `voice:move:requested`                | `{ sourceChannelId, channelId, serverId, channel }`: you're being moved; to that member only                                                               |
| `voice:access:revoked`                | `{ channelId }`: you may no longer be in that call                                                                                                         |
| `voice:disconnected`                  | `{ channelId, reason? }`: you were taken out of a call, by a moderator or by joining one elsewhere (`joined_elsewhere`)                                    |
| `moderation:notice`                   | `{ notice }`: a moderator's message with an action, to that person                                                                                         |
| `user:block:changed`                  | `{ userId, blocked }`: a block added or lifted, to both people                                                                                             |
| `user:peer:setting:updated`           | `{ peerSetting }`: your settings about someone changed; to your own devices                                                                                |
| `user:notification:setting:updated`   | `{ server }` or a channel's setting changed; to your own devices                                                                                           |
| `instance:settings:changed`           | `{}`: instance settings changed; refetch `GET /instance`                                                                                                   |
| `session:revoked`                     | `{ reason }`: this sign-in ended (credentials changed, signed out elsewhere, or expired)                                                                   |
| `federation:delivery:updated`         | What another instance did with a friend request or message you sent there; to your own devices                                                             |
| `federation:queued:updated`           | A message held for an unreachable instance was queued, sent, given up on or discarded                                                                      |

## Server rooms

`SocketService.emitToServer` sends to the room `server:<id>`, which holds every connected member's sockets (bots are reached through their channels). A socket joins its rooms when it connects. **Anything that adds or removes server members must call `SocketService.syncServerRoom(serverId, userIds)` after it commits**, or those people miss the server's events, or keep getting them. A payload carrying someone's status still goes member by member, since each viewer may see a different status.

## Permission changes

Changes to roles and access are sent in parts by `backend/src/services/accessAnnounce.ts`, rather than as one broadcast every member answers by reloading everything:

- the roles themselves: `server:roles:updated` (`rolesChanged`);
- who holds which: `server:member:roles:updated` (`memberRolesChanged`);
- each member's channels and their masks: `server:channels:updated`, per user (`ChannelService.emitServerChannelsUpdated`, sent first);
- whether each affected member still sees the server: `server:user:permissions:changed` (`accessChanged`), to the role's holders, the members assigned, or everyone for channel and category access changes.
