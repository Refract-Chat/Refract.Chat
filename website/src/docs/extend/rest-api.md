# REST endpoints

Base path: `/api/v1`

Unless noted otherwise, endpoints require `Authorization: Bearer <token>`.

People are named by their GUID (`user:<domain>:<uuid>`) in every path parameter (`:userGuid`) and request field (`userGuid`, `userGuids`, `recipientGuid`, `blockedGuid`). A local numeric id, or a GUID that names nobody here, is answered `404 user_not_found`, so accounts can't be listed by counting. Responses still carry `id`, the instance's own key for each person.

## Authentication

### Email

| Method | Endpoint                             | Auth | Notes                                                                               |
| ------ | ------------------------------------ | ---- | ----------------------------------------------------------------------------------- |
| `POST` | `/api/v1/auth/email/register`        | No   | Register with email/password; `persistent: true` as for login. See below            |
| `POST` | `/api/v1/auth/email/login`           | No   | Login; `persistent: true` for a sign-in that lasts until signed out                 |
| `POST` | `/api/v1/auth/email/refresh`         | No   | `{ refreshToken }`: a new session `token` and a `refreshToken` that replaces it     |
| `POST` | `/api/v1/auth/email/check`           | No   | Check login/interstitial status using LOGIN token                                   |
| `POST` | `/api/v1/auth/email/password`        | JWT  | Change password                                                                     |
| `POST` | `/api/v1/auth/email/reset/request`   | No   | Request password reset                                                              |
| `POST` | `/api/v1/auth/email/reset/complete`  | No   | Complete password reset                                                             |
| `POST` | `/api/v1/auth/email/reset/block`     | JWT  | Block reset emails for current account                                              |
| `POST` | `/api/v1/auth/email/verify/request`  | JWT  | Request verification email                                                          |
| `POST` | `/api/v1/auth/email/verify/complete` | No   | Complete email verification                                                         |
| `POST` | `/api/v1/auth/email/change/request`  | JWT  | Request email change                                                                |
| `POST` | `/api/v1/auth/email/change/complete` | No   | Complete email change                                                               |
| `POST` | `/api/v1/auth/email/add`             | JWT  | `{ email, password }`: add an email sign-in to an account without one. Sends a link |
| `POST` | `/api/v1/auth/email/add/complete`    | No   | Complete adding an email sign-in from its link (`{ validationToken }`)              |

Registering, when `auth.email.verificationRequired` is on, answers a new address and one that already has an account the same way: `{ success: true, interstitial: "pending-email-verification" }`, with no user or LOGIN token. The new address gets a verification link; the existing one a notice that someone tried to sign up with it. The person verifies, then signs in. With verification off, a taken address is `409 email_taken`.

### Signing out

| Method   | Endpoint                    | Auth | Notes                                                                                                                   |
| -------- | --------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/api/v1/auth/logout`       | No   | `{ refreshToken }`, current or replaced: ends that sign-in, its sessions and its device's push registration. Idempotent |
| `GET`    | `/api/v1/auth/sign-ins`     | JWT  | The account's live sign-ins, newest first: the device each was made on, and when and where (`lastIp`) it was last used  |
| `DELETE` | `/api/v1/auth/sign-ins/:id` | JWT  | End one other sign-in and its sessions. Refuses the current sign-in (`400`); another account's is `404`                 |
| `DELETE` | `/api/v1/auth/sign-ins`     | JWT  | End every other sign-in. Returns `{ revoked }`; the requesting device keeps its sessions                                |

### OAuth

| Method | Endpoint                                        | Auth | Notes                                                                                                                                                           |
| ------ | ----------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/v1/auth/oauth/:provider/login`            | No   | Get provider login URL                                                                                                                                          |
| `GET`  | `/api/v1/auth/oauth/:provider/callback`         | No   | OAuth callback: `code`, `state`, and `persistent=true` for a sign-in that lasts until signed out                                                                |
| `POST` | `/api/v1/auth/oauth/:provider/handoff/complete` | No   | `{ state, code }` or `{ state, error }`: the browser's step of a handoff sign-in (see below). Returns no tokens                                                 |
| `POST` | `/api/v1/auth/handoff/poll`                     | No   | `{ verifier, persistent? }`: the waiting client's check. `202 { pending: true }` until done, then the sign-in response once                                     |
| `POST` | `/api/v1/auth/oauth/:provider/link`             | JWT  | Start linking a provider to this account. `{ currentPassword?, handoffChallenge? }`; returns `{ authUrl }`. Needs the current password when the account has one |
| `POST` | `/api/v1/auth/oauth/:provider/link/complete`    | JWT  | `{ state, code }`: complete a link started in this app. Only the account that started it can. Returns `{ methods }`                                             |
| `POST` | `/api/v1/auth/oauth/:provider/link/poll`        | JWT  | `{ verifier }`: the desktop app's check for a link finished in the system browser. `202` until done, then `{ methods }` once                                    |

### Sign-in methods

| Method | Endpoint                          | Auth | Notes                                                                                                                                                                      |
| ------ | --------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/auth/methods/:id/remove` | JWT  | `{ currentPassword? }`: remove one of the account's methods, returning `{ methods }`. Refused as `last_auth_method` when it would be the last usable one. Ends no sessions |

`GET /api/v1/user` returns `methods` as sanitised views: `id`, `method`, `methodIdent`, `label` (the email address, or the provider account's email or name), `emailVerified`, `removable`, and timestamps. Secrets and provider payloads are never returned.

**Login handoff.** The login start accepts `?handoff_challenge=` (base64url SHA-256 of a client's secret 43-character verifier). Such a sign-in gets a `handoff.`-prefixed state and finishes at the handoff endpoint rather than the ordinary callback, which refuses handoff states. The outcome waits two minutes in Redis under the challenge, and only `POST /auth/handoff/poll` with the matching verifier takes it, once. Tokens are issued at poll time, so the browser never receives them. The desktop app uses this for OAuth sign-in in the system browser.

## Instance

| Method | Endpoint                          | Auth | Notes                                                              |
| ------ | --------------------------------- | ---- | ------------------------------------------------------------------ |
| `GET`  | `/api/v1/instance`                | No   | Public instance config                                             |
| `GET`  | `/api/v1/instance/beam-locations` | JWT  | City search for Beam's weather: `countryCode`, `name`. 20 a minute |
| `GET`  | `/api/v1/instance/beam-weather`   | JWT  | The weather Beam shows for `locationId`                            |

## GIFs

KLIPY and gifgooder are searched by the server, so their keys stay there. Each result carries the `token` that goes into message text ([GIFs](../internals/features/messages.md#gifs)). `provider` is one of `GET /instance`'s `gifs.providers`, the first by default. Errors: `404 gifs_disabled`, `400 invalid_parameters` for an unknown provider, `502 gif_provider_unavailable`. Results are cached per provider (search 10 minutes, trending 5).

| Method | Endpoint                | Auth | Notes                                                                |
| ------ | ----------------------- | ---- | -------------------------------------------------------------------- |
| `GET`  | `/api/v1/gifs/search`   | JWT  | `q` (required, 50 chars), `provider`, `page` (1–100), `limit` (8–50) |
| `GET`  | `/api/v1/gifs/trending` | JWT  | `provider`, `page`, `limit`                                          |

## Search

Message search, answered by the Meilisearch index and re-checked against the database ([message search](../internals/search.md)). Both endpoints take `q` (required, at most 200 characters), `limit` (1–50, default 25), `offset` (`offset + limit` at most 1000) and `sort` (`newest`, the default, or `relevance`), and return `{ items, estimatedTotal, query }`. Each item is `{ message, channelName, matches }`: the message with its author and `serverId` (null for a direct message), the channel's name (null for a direct message), and `matches` as `{ start, length }` string offsets into `message.content`, empty when the message changed after it was indexed. Hidden messages, and a direct message's history from before the searcher deleted it, are never returned. `503 search_unavailable` when the index cannot be reached.

| Method | Endpoint                                    | Auth | Notes                                                 |
| ------ | ------------------------------------------- | ---- | ----------------------------------------------------- |
| `GET`  | `/api/v1/search/messages`                   | JWT  | Every server channel the user can view, and their DMs |
| `GET`  | `/api/v1/message/channel/:channelId/search` | JWT  | One channel; `view_channel`                           |

## Users

| Method   | Endpoint                         | Auth | Notes                                                                                                                                                                                                                                                       |
| -------- | -------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/user`                   | JWT  | Current user profile                                                                                                                                                                                                                                        |
| `PATCH`  | `/api/v1/user`                   | JWT  | Update current user profile: `username`, `displayName`, `pronouns`, `bio`, `avatarShape`, `primaryColor`, `accentColor`, `customCss`, and pending media ids for `icon`, `banner`, `background`. All checked before anything is saved; `null` clears a field |
| `DELETE` | `/api/v1/user`                   | JWT  | Delete current user account. Body `currentPassword`: required when the account has an email sign-in (OAuth-only accounts need none). Refused while you own a server or are the last instance admin. Shares the `auth` rate limit                            |
| `GET`    | `/api/v1/user/search`            | JWT  | Query: `q`                                                                                                                                                                                                                                                  |
| `GET`    | `/api/v1/user/badges`            | JWT  | Badges you hold, hidden ones included                                                                                                                                                                                                                       |
| `POST`   | `/api/v1/user/badges/seen`       | JWT  | Body `badgeIds`: the "badge unlocked" popup was shown for these                                                                                                                                                                                             |
| `PATCH`  | `/api/v1/user/badges/:badgeId`   | JWT  | Body `hidden`: show or hide one of your badges                                                                                                                                                                                                              |
| `GET`    | `/api/v1/user/:userGuid/profile` | JWT  | Full profile: bio, tagline, colours, background, custom CSS (when the instance allows it), badges you may see, mutual servers and friends, and `canMessage`: whether you may start a conversation with them                                                 |
| `PUT`    | `/api/v1/user/status`            | JWT  | Update current user status                                                                                                                                                                                                                                  |
| `POST`   | `/api/v1/user/turbo`             | JWT  | Unlock Turbo Pro Max, a joke with no payment, which offers the PURE GOLD theme. Takes an empty body                                                                                                                                                         |
| `DELETE` | `/api/v1/user/turbo`             | JWT  | Turn it off                                                                                                                                                                                                                                                 |
| `PATCH`  | `/api/v1/user/preferences`       | JWT  | Update current user preferences                                                                                                                                                                                                                             |

Profile updates also accept two privacy settings, returned only on the account owner's user record:

- `searchVisibility`: who can find you in search and send you friend requests: `everyone`, `mutual_servers` (the default) or `nobody`. Search enforces it for usernames, addresses and GUIDs, and never matches numeric ids; remote results are checked with the home instance. A friend request it refuses is answered `404 user_not_found`.
- `messagePolicy`: who can start a one-to-one conversation with you, add you to a group, and send to you in a one-to-one conversation: `friends` (the default), `friends_of_friends`, `mutual_servers` or `everyone`. Friends always can. A refusal is `403 messaging_not_allowed` (`messaging_blocked` for a block); nothing already said is removed.

Neither removes existing relationships. Status from another instance is visible only to accepted friends, including in nested member and friendship responses.

## Vault

Your encrypted keys; see [User vaults](../internals/user-vault.md). A user session is required (no bots), and responses are never cached.

| Method   | Endpoint                       | Auth | Notes                                                                                                       |
| -------- | ------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/vault`                | JWT  | Your encrypted vault, or `null`                                                                             |
| `POST`   | `/api/v1/vault`                | JWT  | Create it at revision 1, signed; 409 `vault_conflict` if one exists                                         |
| `PUT`    | `/api/v1/vault`                | JWT  | Signed replacement at the current revision + 1, same public keys; 409 if stale                              |
| `DELETE` | `/api/v1/vault`                | JWT  | Delete it and its public keys; 404 if there is none                                                         |
| `GET`    | `/api/v1/vault/keys/:userGuid` | JWT  | Someone's self-signed public keys, or `null` if they have no vault; check them with `verifyVaultPublicKeys` |

## Badges

Server badges need server membership and `manage_badges` (which `server_admin` and ownership imply); instance badges need instance role `ADMIN`. Routes by badge id check whichever the badge's own scope needs. See [profiles and badges](../internals/features/profiles-and-badges.md).

| Method   | Endpoint                                    | Auth | Notes                                                                           |
| -------- | ------------------------------------------- | ---- | ------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/badges/server/:serverId`           | JWT  | The server's badges, with holder counts                                         |
| `POST`   | `/api/v1/badges/server/:serverId`           | JWT  | Body `name`, `description`, `emoji`, `color`, `icon` (pending `badge_icon`)     |
| `GET`    | `/api/v1/badges/instance`                   | JWT  | Instance admins                                                                 |
| `POST`   | `/api/v1/badges/instance`                   | JWT  | Instance admins; same body as a server badge, plus `autoAssign` and `autoRule`  |
| `PATCH`  | `/api/v1/badges/:badgeId`                   | JWT  | Change any of the above                                                         |
| `DELETE` | `/api/v1/badges/:badgeId`                   | JWT  | Deletes it and takes it off everyone                                            |
| `GET`    | `/api/v1/badges/:badgeId/holders`           | JWT  | Who has it, who gave it, why, and whether they hid it                           |
| `PUT`    | `/api/v1/badges/:badgeId/holders/:userGuid` | JWT  | Give it (body `reason`, optional); a server badge only to that server's members |
| `DELETE` | `/api/v1/badges/:badgeId/holders/:userGuid` | JWT  | Take it away                                                                    |

`autoAssign` and `autoRule` (an `IBadgeRule`, checked by `normalizeBadgeRule` in the sdk) are refused on server badges, and `autoAssign: true` is refused without a rule. See [auto-assigned badges](../internals/features/profiles-and-badges.md#auto-assigned-badges).

## Custom emoji

Everyone signed in lists them; changes need instance role `ADMIN` or `MOD`.

| Method   | Endpoint                            | Auth | Notes                                                                                |
| -------- | ----------------------------------- | ---- | ------------------------------------------------------------------------------------ |
| `GET`    | `/api/v1/emoji`                     | JWT  | The packs and emoji you can use                                                      |
| `POST`   | `/api/v1/emoji`                     | JWT  | Add one emoji                                                                        |
| `POST`   | `/api/v1/emoji/import`              | JWT  | Import a pack from a `.zip` or a batch of images, within the `uploads.emoji*` limits |
| `PATCH`  | `/api/v1/emoji/:emojiId`            | JWT  | Rename it                                                                            |
| `DELETE` | `/api/v1/emoji/:emojiId`            | JWT  | Delete it, with its reactions and image                                              |
| `PATCH`  | `/api/v1/emoji/pack/:packId`        | JWT  | Rename a pack                                                                        |
| `DELETE` | `/api/v1/emoji/pack/:packId`        | JWT  | Delete a pack and its emoji                                                          |
| `GET`    | `/api/v1/emoji/pack/:packId/export` | JWT  | Download a pack as a `.zip`                                                          |

## Soundboard

Short clips a server's members play into voice calls. Listing needs server membership; changes need `manage_soundboard` (which `server_admin` and ownership imply). Upload the file first through `POST /api/v1/media/pending` with `mediaType=soundboard_sound`; its format, size and length are limited by the `soundboard.*` settings, and its contents are checked against its extension. Changes are sent to the server's members as `server:soundboard:updated`, carrying the whole list.

Playing happens in the client, which downloads the clip and publishes it on its own LiveKit track (see [LiveKit](../internals/backend/livekit.md#soundboard)).

| Method   | Endpoint                                                     | Auth | Notes                                                                                                                                                        |
| -------- | ------------------------------------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`    | `/api/v1/soundboard/server/:serverId`                        | JWT  | The server's sounds, with each file's URL; `categories` in display order, and `uncategorizedPosition` (Uncategorized's index among them; omitted means last) |
| `POST`   | `/api/v1/soundboard/server/:serverId`                        | JWT  | Body `name`, `mediaId` (pending `soundboard_sound`), `durationMs`, `emoji`, `volume` (0-100); at most `soundboard.maxSoundsPerServer`                        |
| `PATCH`  | `/api/v1/soundboard/server/:serverId/:soundId`               | JWT  | Change `name`, `emoji`, `volume` or `categoryId` (null: Uncategorized)                                                                                       |
| `DELETE` | `/api/v1/soundboard/server/:serverId/:soundId`               | JWT  | Removes it and its file                                                                                                                                      |
| `POST`   | `/api/v1/soundboard/server/:serverId/categories`             | JWT  | Body `name`; new categories go last; at most 100 per server                                                                                                  |
| `PATCH`  | `/api/v1/soundboard/server/:serverId/categories/:categoryId` | JWT  | Rename: body `name`                                                                                                                                          |
| `PUT`    | `/api/v1/soundboard/server/:serverId/categories/order`       | JWT  | Body `order`: every category id once, with one `null` where Uncategorized goes                                                                               |
| `DELETE` | `/api/v1/soundboard/server/:serverId/categories/:categoryId` | JWT  | Removes it; its sounds move to Uncategorized                                                                                                                 |

## Activities

Web apps a call opens together; see [Activity API](activities.md). Everyone signed in can list the
catalog; instance admins change it. An address must be https, on another site than `BASE_URL` unless it is a packaged
activity's, with no credentials in it (`http://localhost` is allowed on a development instance); at most
50 activities. The catalog's origins, other than the instance's own, become the CSP's `frame-src`. Packaged activities
are served outside the API, at `/activities/<id>/`, with the page side of the activity API at
`/activities/refract-activity.js`.

A call's session needs `view_channel`; starting and joining also need `connect` and being in the call, as the voice
server reports it. Ending it for everyone is for whoever started it, anyone in a private call, or someone with
`move_members` there. Changes go to everyone who can see the channel as `activity:session:updated`.

| Method   | Endpoint                                    | Auth  | Notes                                                                                                                                                         |
| -------- | ------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/activity`                          | JWT   | The catalog, by name. With `?channelId=`, the one a call there opens from: another instance's for a voice channel of a server it hosts (then with `instance`) |
| `GET`    | `/api/v1/activity/packaged`                 | Admin | The activities packaged with Refract: `id`, `name`, `description` and the `url` to install each with                                                          |
| `POST`   | `/api/v1/activity`                          | Admin | Body `name` (at most 48), `url`, `description` (at most 300); `201`                                                                                           |
| `PATCH`  | `/api/v1/activity/:activityId`              | Admin | Any of those; calls with it open move to the changed page                                                                                                     |
| `DELETE` | `/api/v1/activity/:activityId`              | Admin | Calls with it open close it                                                                                                                                   |
| `POST`   | `/api/v1/activity/:activityId/refresh`      | Admin | Its page changed: `revision` goes up, and calls with it open load it again, past caches                                                                       |
| `GET`    | `/api/v1/activity/channel/:channelId`       | JWT   | `{ session }`, or `null`; people who left the call are dropped from it                                                                                        |
| `POST`   | `/api/v1/activity/channel/:channelId`       | JWT   | Body `activityId`: open it, or join it if it is the one open. `403 not_in_call`, `409 activity_in_progress`                                                   |
| `DELETE` | `/api/v1/activity/channel/:channelId`       | JWT   | End it for everyone                                                                                                                                           |
| `POST`   | `/api/v1/activity/channel/:channelId/join`  | JWT   | Join the open one                                                                                                                                             |
| `POST`   | `/api/v1/activity/channel/:channelId/leave` | JWT   | Leave it; the last to leave ends it                                                                                                                           |

## Friendships

| Method   | Endpoint                               | Auth | Notes                    |
| -------- | -------------------------------------- | ---- | ------------------------ |
| `GET`    | `/api/v1/friends`                      | JWT  | Accepted friends         |
| `GET`    | `/api/v1/friends/requests/incoming`    | JWT  | Incoming requests        |
| `GET`    | `/api/v1/friends/requests/outgoing`    | JWT  | Outgoing requests        |
| `GET`    | `/api/v1/friends/blocked`              | JWT  | Blocked users            |
| `POST`   | `/api/v1/friends/request`              | JWT  | Body `recipientGuid`     |
| `PATCH`  | `/api/v1/friends/:friendshipId/accept` | JWT  | Accept request           |
| `PATCH`  | `/api/v1/friends/:friendshipId/reject` | JWT  | Reject request           |
| `DELETE` | `/api/v1/friends/:friendshipId`        | JWT  | Remove/cancel friendship |
| `POST`   | `/api/v1/friends/block`                | JWT  | Body `blockedGuid`       |
| `DELETE` | `/api/v1/friends/blocked/:userGuid`    | JWT  | Unblock user             |

## Per-person settings

Your own settings about other people ([People](../internals/features/people.md)).

| Method   | Endpoint               | Auth | Notes                                                                     |
| -------- | ---------------------- | ---- | ------------------------------------------------------------------------- |
| `GET`    | `/api/v1/peer`         | JWT  | Every person you have settings for                                        |
| `PATCH`  | `/api/v1/peer/:peerId` | JWT  | Set any of them: status shown, mute, soundboard mute, volumes, note, tags |
| `DELETE` | `/api/v1/peer/:peerId` | JWT  | Clear them all                                                            |

## Servers

| Method   | Endpoint                                      | Auth | Notes                                                                                                               |
| -------- | --------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/server/list`                         | JWT  | List user servers                                                                                                   |
| `POST`   | `/api/v1/server`                              | JWT  | Create server; instance MOD/ADMIN only when `servers.usersCanCreate` is off                                         |
| `GET`    | `/api/v1/server/:serverId`                    | JWT  | Requires server membership                                                                                          |
| `PATCH`  | `/api/v1/server/:serverId`                    | JWT  | `manage_server`                                                                                                     |
| `DELETE` | `/api/v1/server/:serverId`                    | JWT  | Owner or instance admin; deletes everything in it                                                                   |
| `DELETE` | `/api/v1/server/:serverId/leave`              | JWT  | Leave server (not the owner)                                                                                        |
| `DELETE` | `/api/v1/server/:serverId/members/:userGuid`  | JWT  | `manage_members`                                                                                                    |
| `GET`    | `/api/v1/server/:serverId/members/search`     | JWT  | Search members                                                                                                      |
| `GET`    | `/api/v1/server/invitable/:userGuid`          | JWT  | Friends only: your servers you may invite them to, marking those they're banned from or already invited to          |
| `POST`   | `/api/v1/server/:serverId/invites`            | JWT  | `create_invites`; body `userGuid`: send a friend an invite card                                                     |
| `POST`   | `/api/v1/server/invites/:inviteId/accept`     | JWT  | Accept an invite card, joining the server                                                                           |
| `POST`   | `/api/v1/server/invites/:inviteId/decline`    | JWT  | Decline it                                                                                                          |
| `POST`   | `/api/v1/server/:serverId/transfer`           | JWT  | Owner only; body `userGuid`. The previous owner gets Admin                                                          |
| `PATCH`  | `/api/v1/server/:serverId/members/:userGuid`  | JWT  | Body `nickname` (null clears, 32 max). Your own: anyone. Someone else's: `manage_nicknames` and a role above theirs |
| `POST`   | `/api/v1/server/:serverId/invite-links`       | JWT  | `create_invites`; body `expiresInSeconds`, `maxUses` (null = never / no limit)                                      |
| `GET`    | `/api/v1/server/:serverId/invite-links`       | JWT  | Usable links: everyone's with `manage_invites`, otherwise your own                                                  |
| `DELETE` | `/api/v1/server/:serverId/invite-links/:code` | JWT  | Your own link, or anyone's with `manage_invites`                                                                    |
| `GET`    | `/api/v1/server/invite-links/:code`           | JWT  | Preview: server, inviter, member count, `isMember`; `404`/`410` when gone                                           |
| `POST`   | `/api/v1/server/invite-links/:code/join`      | JWT  | Join; an existing member just gets `alreadyMember: true`; banned `403`                                              |
| `GET`    | `/api/v1/server/:serverId/audit-log`          | JWT  | `view_audit_log`; newest first, query `before`, `limit` (50, max 100), `action`, `actorId`                          |

## Bots

For people who may manage the server's bots: its owner, admins and members with `create_bots`. A bot token can't use these ([Bots](bots.md)).

| Method   | Endpoint                                            | Auth | Notes                                                                     |
| -------- | --------------------------------------------------- | ---- | ------------------------------------------------------------------------- |
| `GET`    | `/api/v1/server/:serverId/bots`                     | JWT  | The server's bots, and the creation limits                                |
| `POST`   | `/api/v1/server/:serverId/bots`                     | JWT  | Create one; answers with its token, shown once                            |
| `POST`   | `/api/v1/server/:serverId/bots/preview`             | JWT  | What a bot with the given roles and ceilings could do, channel by channel |
| `GET`    | `/api/v1/server/:serverId/bots/username`            | JWT  | Whether a handle is free                                                  |
| `PATCH`  | `/api/v1/server/:serverId/bots/:botId`              | JWT  | Its name, handle, roles, ceilings, or whether it's enabled                |
| `PATCH`  | `/api/v1/server/:serverId/bots/:botId/profile`      | JWT  | Its profile, as for a person                                              |
| `POST`   | `/api/v1/server/:serverId/bots/:botId/avatar`       | JWT  | Upload its picture                                                        |
| `DELETE` | `/api/v1/server/:serverId/bots/:botId/avatar`       | JWT  | Remove its picture                                                        |
| `POST`   | `/api/v1/server/:serverId/bots/:botId/rotate-token` | JWT  | A new token; the old one stops working                                    |
| `DELETE` | `/api/v1/server/:serverId/bots/:botId`              | JWT  | Delete it                                                                 |

## Channels

| Method   | Endpoint                                                  | Auth | Notes                                                                                                                                                                                      |
| -------- | --------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET`    | `/api/v1/channel/private`                                 | JWT  | List private channels; a one-to-one one carries `messagingRefusal` (`messaging_blocked`, `messaging_not_allowed` or null)                                                                  |
| `POST`   | `/api/v1/channel/private`                                 | JWT  | Create/get private channel; body `userGuids`, each of whom must let you message them (`messagePolicy`), at most 25 people                                                                  |
| `POST`   | `/api/v1/channel/private/:channelId/members`              | JWT  | Members only; body `userGuids`, each of whom must let you message them: they join it with its history                                                                                      |
| `PUT`    | `/api/v1/channel/private/:channelId/hidden`               | JWT  | Members only; hide it from your own list and read it, until the next message in it                                                                                                         |
| `DELETE` | `/api/v1/channel/private/:channelId/hidden`               | JWT  | Members only; show a hidden private channel again                                                                                                                                          |
| `DELETE` | `/api/v1/channel/private/:channelId/history`              | JWT  | Members only; delete it for yourself: everything said so far stops being yours (lists, replies, reactions, pins, mentions), and it leaves your list until the next message. Others keep it |
| `GET`    | `/api/v1/channel/server/:serverId`                        | JWT  | List server channels                                                                                                                                                                       |
| `POST`   | `/api/v1/channel/server/:serverId`                        | JWT  | `create_channels`                                                                                                                                                                          |
| `PATCH`  | `/api/v1/channel/server/:serverId/:channelId`             | JWT  | `update_channels`                                                                                                                                                                          |
| `DELETE` | `/api/v1/channel/server/:serverId/:channelId`             | JWT  | `delete_channels`                                                                                                                                                                          |
| `DELETE` | `/api/v1/channel/private/:channelId/members/:userGuid`    | JWT  | Remove private channel member; your own GUID leaves it                                                                                                                                     |
| `GET`    | `/api/v1/channel/:channelId/members`                      | JWT  | Channel member list                                                                                                                                                                        |
| `POST`   | `/api/v1/channel/server/:serverId/categories`             | JWT  | `create_channels`                                                                                                                                                                          |
| `PATCH`  | `/api/v1/channel/server/:serverId/categories/:categoryId` | JWT  | `update_channels`                                                                                                                                                                          |
| `DELETE` | `/api/v1/channel/server/:serverId/categories/:categoryId` | JWT  | `delete_channels`; its channels move out of any category                                                                                                                                   |
| `POST`   | `/api/v1/channel/server/:serverId/:channelId/duplicate`   | JWT  | `create_channels` (+ `update_roles` when the source has role rows); body `name` optional                                                                                                   |
| `PATCH`  | `/api/v1/channel/private/:channelId`                      | JWT  | Members only; body `name`: rename a group conversation                                                                                                                                     |
| `PUT`    | `/api/v1/channel/server/:serverId/layout`                 | JWT  | `update_channels`; body `channels`, `categories`: save the order everyone sees                                                                                                             |

Channel update also takes `slowModeSeconds` (text, 0 to 21600), `userLimit` (voice, 0 to 99) and
`syncWithCategory: true` (needs `update_roles`). Category update also takes `isPrivate` and `accessRoleIds`,
which are copied onto every channel that follows the category.

Sending during slow mode is `429 slow_mode`; joining a full voice channel is `403 channel_full` (`move_members`
and a moderator's temporary move are exempt).

## Notification Settings

The caller's own settings. A server row and each channel row exist only while something differs from the default.

| Method  | Endpoint                                   | Auth | Notes                                                                                    |
| ------- | ------------------------------------------ | ---- | ---------------------------------------------------------------------------------------- |
| `GET`   | `/api/v1/notifications`                    | JWT  | `{ servers, channels }`, non-default settings only                                       |
| `PATCH` | `/api/v1/notifications/server/:serverId`   | JWT  | Membership; `muted`, `muteDurationSeconds`, `level`, `suppressEveryone`, `suppressRoles` |
| `PATCH` | `/api/v1/notifications/channel/:channelId` | JWT  | `view_channel`; `muted`, `muteDurationSeconds`, `level` (null = server's)                |

### Mobile push devices

| Method   | Path                                               | Auth | Notes                                                                                                                                       |
| -------- | -------------------------------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/api/v1/notifications/devices`                    | JWT  | Upsert `{ deviceId, platform, applicationId, token, encryptionKey, name?, apnsEnvironment? }`; the session must belong to a sign-in (`sid`) |
| `GET`    | `/api/v1/notifications/devices`                    | JWT  | The current user's devices: id, platform, app id, name, `enabled`, `updatedAt`. Tokens and keys are omitted                                 |
| `PATCH`  | `/api/v1/notifications/devices/:deviceId`          | JWT  | `{ enabled }`; off survives the phone registering again                                                                                     |
| `DELETE` | `/api/v1/notifications/devices/:deviceId`          | JWT  | Idempotent removal scoped to the current user                                                                                               |
| `POST`   | `/api/v1/notifications/devices/:deviceId/test`     | JWT  | Sends an encrypted test push; `{ accepted, failure }`. 503 `push_unavailable` without a relay credential                                    |
| `POST`   | `/api/v1/notifications/devices/:deviceId/sign-out` | JWT  | Ends the sign-in the device registered with, as for a lost phone                                                                            |

See [mobile push notifications](../internals/mobile-push.md) for what is pushed to whom, and the encryption.

## Moderation

Permission checks live in `ModerationService`, since each action also has rules about who it may target.

| Method   | Endpoint                                                           | Auth | Notes                                                                                                                                                             |
| -------- | ------------------------------------------------------------------ | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/moderation/notices`                                       | JWT  | Unacknowledged notices                                                                                                                                            |
| `POST`   | `/api/v1/moderation/notices/:noticeId/acknowledge`                 | JWT  | Mark a notice read                                                                                                                                                |
| `POST`   | `/api/v1/moderation/servers/:serverId/members/:userGuid/timeout`   | JWT  | `timeout_members`                                                                                                                                                 |
| `DELETE` | `/api/v1/moderation/servers/:serverId/members/:userGuid/timeout`   | JWT  | `timeout_members`                                                                                                                                                 |
| `POST`   | `/api/v1/moderation/voice/:channelId/members/:userGuid/disconnect` | JWT  | `move_members` on the channel                                                                                                                                     |
| `POST`   | `/api/v1/moderation/servers/:serverId/bans/:userGuid`              | JWT  | `ban_members`; body `message`, `note`, `durationSeconds` (null = permanent), `hideMessagesSeconds` (seconds back, `"all"`, or null). Works on non-members by GUID |
| `GET`    | `/api/v1/moderation/servers/:serverId/bans`                        | JWT  | `ban_members`; most recent first                                                                                                                                  |
| `PATCH`  | `/api/v1/moderation/servers/:serverId/bans/:userGuid`              | JWT  | `ban_members`; body `note` (null clears)                                                                                                                          |
| `DELETE` | `/api/v1/moderation/servers/:serverId/bans/:userGuid`              | JWT  | `ban_members`; lift a ban. `?unhideMessages=true` shows the messages the ban hid                                                                                  |

## Messages

| Method   | Endpoint                                                            | Auth | Notes                                                                                          |
| -------- | ------------------------------------------------------------------- | ---- | ---------------------------------------------------------------------------------------------- |
| `POST`   | `/api/v1/message/channel/:channelId`                                | JWT  | `send_messages`; `queueIfUnreachable` holds one for an unreachable instance                    |
| `DELETE` | `/api/v1/message/channel/:channelId/queued/:guid`                   | JWT  | Discard the caller's own held (or given up on) message                                         |
| `PATCH`  | `/api/v1/message/channel/:channelId/:messageId`                     | JWT  | `view_channel` (+ ownership/manage check in controller)                                        |
| `DELETE` | `/api/v1/message/channel/:channelId/:messageId`                     | JWT  | `view_channel` (+ ownership/manage check in controller)                                        |
| `GET`    | `/api/v1/message/channel/:channelId`                                | JWT  | List channel messages; `beforeId`/`afterId` order same-ms ties by id                           |
| `GET`    | `/api/v1/message/channel/:channelId/around/:messageId`              | JWT  | Context around message: 50 either side                                                         |
| `GET`    | `/api/v1/message/guid/:guid`                                        | JWT  | Where a message is, for a link to it; see [Message links](#message-links)                      |
| `GET`    | `/api/v1/message/channel/:channelId/search`                         | JWT  | `view_channel`; search this channel, see [Search](#search)                                     |
| `POST`   | `/api/v1/message/channel/:channelId/pin/:messageId`                 | JWT  | `manage_pins`                                                                                  |
| `DELETE` | `/api/v1/message/channel/:channelId/pin/:messageId`                 | JWT  | `manage_pins`                                                                                  |
| `GET`    | `/api/v1/message/channel/:channelId/pins`                           | JWT  | List pins                                                                                      |
| `POST`   | `/api/v1/message/channel/:channelId/poll`                           | JWT  | `send_messages` + `create_polls`; server text channels and group chats only                    |
| `PUT`    | `/api/v1/message/channel/:channelId/:messageId/poll/votes`          | JWT  | `add_reactions`; `{ optionIds }` replaces your vote, `[]` takes it back                        |
| `POST`   | `/api/v1/message/channel/:channelId/:messageId/poll/end`            | JWT  | `view_channel` (+ creator or `manage_messages` check in controller)                            |
| `POST`   | `/api/v1/message/channel/:channelId/:messageId/forward`             | JWT  | `view_channel`; body `targetChannelId`, optional `content`. Needs sending rights in the target |
| `POST`   | `/api/v1/message/channel/:channelId/buzz`                           | JWT  | `send_messages`; `/buzz` in a private conversation                                             |
| `GET`    | `/api/v1/message/urgent`                                            | JWT  | Your urgent messages not yet read                                                              |
| `PUT`    | `/api/v1/message/channel/:channelId/:messageId/reactions`           | JWT  | `add_reactions`; body `emoji` or `customEmojiId`. Adding your own again does nothing           |
| `DELETE` | `/api/v1/message/channel/:channelId/:messageId/reactions/:emojiKey` | JWT  | Remove your reaction; URL-encode the key                                                       |
| `GET`    | `/api/v1/message/channel/:channelId/:messageId/reactions`           | JWT  | `view_channel`; who reacted with what                                                          |

### Message links

`GET /api/v1/message/guid/:guid` answers `{ messageId, channelId, serverId }` for a message the caller can read now: `view_channel` by their own access, with no instance-admin bypass, and nothing from history they deleted for themselves. Anything else, an unknown or malformed GUID included, is the same `404 message_not_found`, so a link says nothing about a message its holder can't see. Only copies held here are found; a GUID is never asked of another instance. Clients open the result like any other jump to a message, after the channel's 18+ warning.

### Reactions

Each reaction response lists one entry per emoji: `emojiKey`, `emoji`, `customEmoji`, `count`, whether you reacted (`me`), and who did. A message holds up to `servers.maxDistinctReactions` different emoji (20 by default); people can still join one already there.

## Calendar

Events in a server's calendar ([Calendars and events](../internals/features/calendar-events.md)). Server routes need membership and the calendar turned on; changes need the event permission named.

| Method   | Endpoint                                             | Auth | Notes                               |
| -------- | ---------------------------------------------------- | ---- | ----------------------------------- |
| `GET`    | `/api/v1/calendar/servers/:serverId/events`          | JWT  | Events in a date range              |
| `GET`    | `/api/v1/calendar/servers/:serverId/events/:eventId` | JWT  | One event                           |
| `POST`   | `/api/v1/calendar/servers/:serverId/events`          | JWT  | `create_events`                     |
| `PATCH`  | `/api/v1/calendar/servers/:serverId/events/:eventId` | JWT  | `update_events`                     |
| `DELETE` | `/api/v1/calendar/servers/:serverId/events/:eventId` | JWT  | `delete_events`                     |
| `GET`    | `/api/v1/calendar/servers/:serverId/unread`          | JWT  | Events you haven't seen             |
| `POST`   | `/api/v1/calendar/servers/:serverId/seen`            | JWT  | Mark events seen                    |
| `GET`    | `/api/v1/calendar/invitations`                       | JWT  | Your invitations, from every server |
| `POST`   | `/api/v1/calendar/invitations/read`                  | JWT  | Mark them all read                  |
| `POST`   | `/api/v1/calendar/invitations/:invitationId/read`    | JWT  | Mark one read                       |
| `POST`   | `/api/v1/calendar/invitations/:invitationId/respond` | JWT  | Accepted, tentative or declined     |
| `GET`    | `/api/v1/calendar/reminders`                         | JWT  | Your reminders that are due         |
| `POST`   | `/api/v1/calendar/reminders/:reminderId/snooze`      | JWT  | Snooze one                          |
| `POST`   | `/api/v1/calendar/reminders/:reminderId/dismiss`     | JWT  | Dismiss one                         |

## Read State

| Method | Endpoint                                 | Auth | Notes                                                                   |
| ------ | ---------------------------------------- | ---- | ----------------------------------------------------------------------- |
| `GET`  | `/api/v1/read`                           | JWT  | Unread counts (optional `serverId` query)                               |
| `POST` | `/api/v1/read/:channelId`                | JWT  | Update read position                                                    |
| `GET`  | `/api/v1/read/:channelId`                | JWT  | Get read state                                                          |
| `POST` | `/api/v1/read/:channelId/mark-all`       | JWT  | Mark all read                                                           |
| `POST` | `/api/v1/read/server/:serverId/mark-all` | JWT  | Mark every channel you can see in the server read; returns `channelIds` |

## Roles

| Method   | Endpoint                                                   | Auth | Notes                                                                  |
| -------- | ---------------------------------------------------------- | ---- | ---------------------------------------------------------------------- |
| `GET`    | `/api/v1/role/:serverId`                                   | JWT  | List roles                                                             |
| `POST`   | `/api/v1/role/:serverId`                                   | JWT  | `create_roles`                                                         |
| `POST`   | `/api/v1/role/:serverId/positions`                         | JWT  | `update_roles`                                                         |
| `GET`    | `/api/v1/role/:serverId/:roleId`                           | JWT  | Get single role                                                        |
| `PATCH`  | `/api/v1/role/:serverId/:roleId`                           | JWT  | `update_roles`                                                         |
| `DELETE` | `/api/v1/role/:serverId/:roleId`                           | JWT  | `delete_roles`                                                         |
| `GET`    | `/api/v1/role/:serverId/member/:userGuid`                  | JWT  | Member roles                                                           |
| `PUT`    | `/api/v1/role/:serverId/member/:userGuid`                  | JWT  | `assign_roles`; body `roleIds`: replace the member's roles             |
| `GET`    | `/api/v1/role/:serverId/:roleId/members`                   | JWT  | Who holds the role                                                     |
| `PUT`    | `/api/v1/role/:serverId/:roleId/members`                   | JWT  | `assign_roles`; body `userGuids`: replace who holds it                 |
| `POST`   | `/api/v1/role/:serverId/member/:userGuid`                  | JWT  | `assign_roles`, body `roleId`                                          |
| `DELETE` | `/api/v1/role/:serverId/member/:userGuid/:roleId`          | JWT  | `assign_roles`                                                         |
| `GET`    | `/api/v1/role/:serverId/channel/:channelId/overrides`      | JWT  | Every role's override; `view_channel`                                  |
| `PATCH`  | `/api/v1/role/:serverId/channel/:channelId/role/:roleId`   | JWT  | `update_roles`; see [Permissions](../internals/backend/permissions.md) |
| `GET`    | `/api/v1/role/:serverId/category/:categoryId/overrides`    | JWT  | Every role's override on a category                                    |
| `PATCH`  | `/api/v1/role/:serverId/category/:categoryId/role/:roleId` | JWT  | `update_roles`; copied onto the channels following the category        |

## Media

| Method | Endpoint                                          | Auth | Notes                                                                                                                                                                                                                                                                                              |
| ------ | ------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/media/pending`                           | JWT  | Upload bytes as `application/octet-stream`; query `mediaType`, `filename`, `mimeType`. Profile pictures (`user_icon`, `user_banner`, `user_background`, `badge_icon`) also take `crop=x,y,width,height`, or `crop=x,y,width,height,rotation` to turn the picture that many degrees clockwise first |
| `GET`  | `/api/v1/media/message_attachment/:guid`          | JWT  | Current access to the conversation required                                                                                                                                                                                                                                                        |
| `GET`  | `/api/v1/media/message_attachment/:guid/playback` | JWT  | An MP4 copy of a WebM attachment, made with ffmpeg; the same access check                                                                                                                                                                                                                          |
| `GET`  | `/api/v1/media/:type/:guid`                       | No   | Linked media only; referer hotlink check is enforced                                                                                                                                                                                                                                               |
| `GET`  | `/api/v1/media/:type/:guid/poster`                | No   | A WebM `user_icon` or `user_banner`'s still frame (`image/webp`); the media's `posterUrl`. Same checks as above                                                                                                                                                                                    |

`user_icon` and `user_banner` also accept WebM video (`mimeType=video/webm`) when the instance reports `profiles.videoImages`. The server re-encodes it with ffmpeg: cropped, scaled down, cut to `profiles.videoMaxSeconds`, silent, and without metadata.

Pending media is linked by whatever uses it, such as `PATCH /api/v1/user` for profile pictures. Profile pictures are checked by their content, cropped when asked, scaled down to their kind's size and stripped of metadata; see [profiles and badges](../internals/features/profiles-and-badges.md).

## Live

| Method | Endpoint                          | Auth | Notes                                                  |
| ------ | --------------------------------- | ---- | ------------------------------------------------------ |
| `GET`  | `/api/v1/live/private`            | JWT  | Your private channels only                             |
| `GET`  | `/api/v1/live/channel/:channelId` | JWT  | `view_channel`                                         |
| `GET`  | `/api/v1/live/server/:serverId`   | JWT  | Server membership required                             |
| `GET`  | `/api/v1/live/servers`            | JWT  | Who is in each voice channel of every server you're in |

## LiveKit

| Method   | Endpoint                            | Auth | Notes                                                                                    |
| -------- | ----------------------------------- | ---- | ---------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/livekit/token/:channelId`  | JWT  | `connect` permission                                                                     |
| `PATCH`  | `/api/v1/livekit/state/:channelId`  | JWT  | Body `isMuted`, `isDeaf`: your indicators in the call                                    |
| `PATCH`  | `/api/v1/livekit/afk/:channelId`    | JWT  | Body `isAfk`: mark yourself away in the call, or back                                    |
| `POST`   | `/api/v1/livekit/move/:channelId`   | JWT  | `move_members`; body `userGuid`, `sourceChannelId`: move someone into this voice channel |
| `DELETE` | `/api/v1/livekit/access/:channelId` | JWT  | Give up the temporary access a move granted                                              |

The mobile app sends `X-Refract-Client: mobile`, and its token marks the participant `client: "mobile"`, so listeners use that person's mobile volume. Nothing else depends on it.

## Admin

Requires JWT plus instance role `ADMIN` or `MOD`.

| Method   | Endpoint                                          | Notes                                                                                                                                  |
| -------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/v1/admin/users`                             | List users with `serverCount`, `banCount` (server bans not yet run out), `blockedByCount`, and for admins `lastSeenAt`                 |
| `GET`    | `/api/v1/admin/users/:userGuid`                   | `ADMIN` only: the servers the user is in (roles, nickname, owner, timeout) and the bans in force on them                               |
| `GET`    | `/api/v1/admin/servers`                           | List servers                                                                                                                           |
| `GET`    | `/api/v1/admin/stats`                             | Instance stats                                                                                                                         |
| `GET`    | `/api/v1/admin/analytics?range=24h\|7d\|30d\|90d` | `ADMIN` only: Stats for nerds' inventory, settings, time series and recent process samples. Without `range`, the admin's saved one     |
| `PATCH`  | `/api/v1/admin/analytics/settings`                | `ADMIN` only: the instance's collection settings                                                                                       |
| `PATCH`  | `/api/v1/admin/analytics/preferences`             | `ADMIN` only: the signed-in admin's own dashboard                                                                                      |
| `GET`    | `/api/v1/admin/approvals/pending`                 | Pending users                                                                                                                          |
| `POST`   | `/api/v1/admin/users/:userGuid/role`              | Update instance role                                                                                                                   |
| `POST`   | `/api/v1/admin/users/:userGuid/profile/reset`     | Clear someone's display name, tagline, bio, colours, custom CSS and pictures; moderators cannot reset an admin                         |
| `GET`    | `/api/v1/admin/config`                            | Every instance setting, as `{ value, isSet, updatedAt, updatedBy }`; secrets carry no `value`                                          |
| `PATCH`  | `/api/v1/admin/config`                            | Body `values` (`null` restores a default; an empty secret keeps the saved one) and `removeProviders`. Each key's `editRole` is checked |
| `GET`    | `/api/v1/admin/ip-bans`                           | `ADMIN` only                                                                                                                           |
| `POST`   | `/api/v1/admin/ip-bans`                           | `ADMIN` only; body `address` (or a CIDR range) or `userGuid`, and `reason`                                                             |
| `DELETE` | `/api/v1/admin/ip-bans/:banId`                    | `ADMIN` only                                                                                                                           |
| `GET`    | `/api/v1/admin/users/:userGuid/ips`               | `ADMIN` only: the addresses the account connects from                                                                                  |
| `GET`    | `/api/v1/admin/push-relay`                        | `ADMIN` only: this instance's push relay registration                                                                                  |
| `POST`   | `/api/v1/admin/push-relay/register`               | `ADMIN` only: ask the relay for access                                                                                                 |
| `POST`   | `/api/v1/admin/push-relay/check`                  | `ADMIN` only: check whether the relay has approved it                                                                                  |

Additional account-management endpoints:

| Method   | Endpoint                          | Body                     | Access           |
| -------- | --------------------------------- | ------------------------ | ---------------- |
| `DELETE` | `/api/v1/admin/users/:userGuid`   | None                     | `ADMIN`          |
| `POST`   | `/api/v1/admin/users/bulk/role`   | `{ userGuids, newRole }` | `ADMIN` or `MOD` |
| `POST`   | `/api/v1/admin/users/bulk/delete` | `{ userGuids }`          | `ADMIN`          |

Bulk requests take 1 to 100 user GUIDs and change none unless all are valid. Moderators can't edit admins or grant `ADMIN`, and nobody can remove the last admin. Someone from another instance can only be allowed (`USER`) or denied (`DENIED`). Deleting refuses your own account and anyone who owns a server, and keeps what they shared.

## Federation

Not under `/api/v1`. `GET /.well-known/refract.json` says who this instance is and the key it signs with. The server-to-server API at `/federation/v1` takes only requests signed by another instance; see [Federation protocol](../internals/federation-protocol.md) for its endpoints and events. Both return 404 while federation is off.

Instance admins (`ADMIN` only) manage other instances under `/api/v1/admin/federation`, as the **Manage instance → Federation** page and `yarn cli --federation-trust` do:

| Method | Path                                                            | Body               | Does                                                                                                                                                     |
| ------ | --------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/v1/admin/federation`                                      | None               | This instance's domain and key fingerprint, the config's lists, and every instance known: trust, policy, keys, held and parked counts, copies we hold    |
| `POST` | `/api/v1/admin/federation/instances/:instanceId/approve`        | `{ heldMessages }` | Lets the instance in; `heldMessages` is `process` or `discard` for what it sent while waiting. Parked deliveries are sent                                |
| `POST` | `/api/v1/admin/federation/instances/:instanceId/reject`         | None               | Refuses it; what was held and parked is thrown away                                                                                                      |
| `POST` | `/api/v1/admin/federation/instances/:instanceId/key/accept`     | `{ heldMessages }` | Pins the new key it shows                                                                                                                                |
| `POST` | `/api/v1/admin/federation/instances/:instanceId/key/reject`     | None               | Refuses the new key; what was signed with it is thrown away                                                                                              |
| `POST` | `/api/v1/admin/federation/instances/:instanceId/check`          | None               | Reads its well-known file now: `available` (and parked deliveries sent) if it answers, `unavailable` if not. A new key in it waits for an admin as usual |
| `GET`  | `/api/v1/admin/federation/instances/:instanceId/issues`         | None               | What failed to deliver to or from it                                                                                                                     |
| `POST` | `/api/v1/admin/federation/instances/:instanceId/issues/retry`   | `{ keys }`         | Retry those issues, or all of them without `keys`                                                                                                        |
| `POST` | `/api/v1/admin/federation/instances/:instanceId/issues/dismiss` | `{ keys }`         | Dismiss those issues, or all of them                                                                                                                     |

Each answers `{ success, instance }` with the instance as it now is, `404 not_found` for an unknown id, and `403` for anyone but an instance admin.

The client API changes for federation:

- `GET /user/search?q=` also accepts `user@instance` and user GUIDs, looking the person up on their own instance.
- `GET /server/invite-links/:code?instance=` and `POST /server/invite-links/:code/join` with `{ instance }` open and join invites to servers on other instances.
- Users, servers and channels owned by another instance carry `instance` (its domain).
- Changes to another instance's server or channel return `409 remote_object_readonly`, except for what goes to the owner: sending, editing and deleting messages, leaving, read state, conversation membership, a voice channel's activity, and the managed server routes (settings and pictures, channels, roles, members, moderation, invite links, the soundboard, calendar events, bots, the audit log), which a member uses as their roles there allow. See "Managing a server elsewhere" in [Federation protocol](../internals/federation-protocol.md).

## Response Shape

- Success: `{ success: true, ... }`
- Error: `{ success: false, error: { code, message } }`

## Rate limits

Each route counts against a bucket (`read`, `write`, `upload`, `auth`, `admin` and others), per signed-in account or address. The limits are instance settings: see [Request limits](../configure/app-config.md#request-limits). Over a limit, a request answers `429`.

## Related

- [Socket events](socket-events.md)
- [LiveKit](../internals/backend/livekit.md)
