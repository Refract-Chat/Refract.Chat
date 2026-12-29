# Federation

Refract instances talk to each other so that people on different instances can be friends, message each other, share group chats, join each other's servers and call each other. This page describes how that works, for people developing Refract; turning it on and approving instances is in [Federation](../extend/federation.md). The code lives in `backend/src/federation/`, and the shared contract in `sdk/src/types/federation.ts` and `sdk/src/guid.ts`.

It is version 2 of the protocol, and like the rest of the API it is not stable yet. Instances only federate with others on the same major version (`isCompatibleFederationVersion`); there is no compatibility mode.

## Terms

- **Instance**: one deployment of Refract, named by its domain (`BASE_DOMAIN`), e.g. `chat.example.com`. Dev instances may include a port: `localhost:8778`.
- **Server**: a community on an instance, with channels, roles and members.
- **Channel**: a text or voice channel in a server, or a private conversation (a DM or group chat). All of these are the same `Channel` object and federate the same way.
- **User**: an account on an instance. Across instances a user is named by their address, `username@instance` (FQUN), or by their GUID.

## Identity

### GUIDs

Every object that crosses instances has a GUID, `type:instance:uuid`, where the instance is the domain of the instance that **minted** it, usually the one that owns it:

```
user:dev.refract.chat:d479de4c-ad01-413e-bf47-5d85cfdb0ceb
server:dev.refract.chat:f4f2ba6f-c028-401e-8d48-4c5079cb8364
channel:localhost:8778:db0188ca-f5d6-45df-ad52-42e9adcd8569
```

The parts are strict, and anything else is not a GUID:

- the type is lowercase, at most 16 characters;
- the instance is a lowercase host name of at most 190 characters (labels of up to 63), optionally with a port from 1 to 65535. It is everything between the first and last colon;
- the id is a version 4 UUID.

So every GUID fits in 256 characters, the width of every GUID column. `parseGuid`, `formatGuid`, `guidInstance` and `isGuidOfType` are in the SDK.

Numeric ids are local to an instance. Between instances, objects are referred to by GUID, including mentions in message content: `<@user:12>` here becomes `<@guid:user:a.example:…>` on the wire, and is turned back into the receiver's own id (`toFederatedMentions` / `fromFederatedMentions`). Soundboard snapshots also retain the host's numeric sound IDs for entrance preferences and playback, always scoped to the server GUID; they are never looked up as local sound rows on a receiving instance.

**`BASE_DOMAIN` must not change** once an instance has data: other instances know its objects by GUIDs that contain it.

`BASE_DOMAIN` is always in its ASCII form: an international name is written as its `xn--` labels (`xn--bdk.xn--q9jyb4c`, not `ツ.みんな`). The same form goes in GUIDs, addresses and on the wire; clients decode it only to show it.

### Usernames

A username is unique on its own instance, ignoring case (the `users_username_unique` index). Across instances people are told apart by address or GUID: `bob@a.example` and `bob@b.example` are different people.

Profile search visibility is enforced by the user's home instance: everyone, only viewers who share a server (the default), or nobody. Discovery requests carry the signed viewer identity, including exact address and GUID searches. Cached remote search matches are rechecked at the source. The private setting is not part of public user descriptions; existing memberships, conversations and friendships continue to work.

"Who can message me" and friend requests are decided by the recipient's home instance too, with the same code as for its own users. Before a friend request, a new conversation, adding someone to a group, or a message in a one-to-one conversation the sender's instance holds, the sender's instance asks `GET /users/:guid?search=1` (friend requests) or `?message=1`, signed as the sender. A refusal comes back as the sender's error (`404 user_not_found`, `403 messaging_not_allowed` or `messaging_blocked`). A pass is kept for a minute; if the instance can't be reached the message waits as any other does. Arriving friend requests, conversation snapshots and one-to-one messages are checked again on receipt, and refused ones aren't kept.

### Who owns what

- A **user** is owned by their home instance.
- A **server**, and everything in it (roles, categories, channels, members, messages), is owned by the instance it was created on.
- A **DM or group chat** is owned by the instance of whoever started it.

Only the owner changes an object. Other instances keep **copies**:

- Copies are ordinary rows marked with `instanceId` (the owner's `Instances` row), `remoteSyncedAt` and `remoteVersion`, so permissions, lists, sockets and unread counts work on them unchanged.
- A copy of a person is a User row whose username is their full address. It never signs in here: it has no sign-in methods, no credential is ever issued for it (`remote_account`), and an admin here can only allow it (USER) or deny it (DENIED). Its instance's requests for someone denied here are refused.
- A copy of a bot's account is marked as a bot (`isBot`), on its own instance's word only (`IFederatedUser.isBot`). The apps show the mark and leave copies of bots out of what only people do (friend requests, direct messages, event attendees, owning a server). Everything that governs a bot (its token, caps and exemptions) belongs to the instance that keeps it, and checks `isBot` only where `instanceId` is null.

### How an instance vouches for its users

Users never sign in to another instance. Their home instance signs every request it makes for them (see [Signed requests](#signed-requests)), and names the user in the `Refract-Actor` header. An instance may only act for users whose GUIDs name it. Requests about other people's users are refused, as are events about objects the sender does not own.

The receiving instance then re-checks everything with the same services and permission checks it uses for its own users, acting as the remote user's local copy. A remote member of a server is subject to that server's roles like anyone else.

Trust also runs the other way. An owner decides what happens in its servers and conversations, but never speaks for another instance's users:

- **Servers.** One of our users becomes a member of a copied server only by joining through us. A snapshot listing them otherwise is ignored for them.
- **Conversations.** One of our users is put in a conversation owned elsewhere only as the rules here would allow: a DM with someone they haven't blocked, or a group with one of their friends in it.
- **Messages.** An event never brings words of one of our users that we didn't send. Their messages reach the owner through us, under a GUID we give them, and come back in the owner's reply. If that reply is lost, the owner's event about the message is taken instead, in the words we sent. The owner may still hide or delete them.
- **Calls.** A call one of our users starts is rung here when they start it. An event reporting one is ignored.

History fetched from an owner (on joining, and when scrolling back) is trusted as its record of the channel.

## Discovery: the well-known file

Each instance publishes `GET /.well-known/refract.json`:

```json
{
  "version": "2.3.0",
  "base_url": "dev.refract.chat",
  "federation_url": "https://dev.refract.chat/federation/v1",
  "livekit_url": "wss://livekit.dev.refract.chat",
  "public_key": "<base64 SPKI DER of its Ed25519 key>"
}
```

When another instance reads it, the file is refused unless:

- `version` is the same major version of the protocol;
- `base_url` is the domain that was asked for;
- `federation_url` is on that same host, over HTTPS (so an instance cannot point us at someone else's server);
- `livekit_url`, if any, is a `wss://` address: clients connect to it directly. An instance that moves its voice server (or sets one up after others first read its file) is followed at its next call: a token naming an address other than the one held has the file read again, at most once a minute, before it is refused;
- the key is an Ed25519 public key.

Instances are remembered in the `Instances` table. Once we hold an instance's key and address, nothing waits on its file again: a file more than 24 hours old is re-read in the background the next time we send that instance something (at most every five minutes while it can't be read), and what we hold stands meanwhile. An instance we have never heard of is looked up the first time a request names it, at most once a minute per domain, so requests naming made-up domains can't make us fetch from them at will. A request from one whose key we couldn't read just then is answered `503` rather than as a bad signature: told to come back, it sends again, where a refusal would have it drop what it sent for good. Where an instance is hosted doesn't matter: what we trust is its key.

## Trust and approval

The first key we see for an instance is **pinned**. Requests are only ever verified with a key we pinned or one waiting for an admin, never with one just fetched to check them.

- **A new key.** When a signature fails, the instance's file is re-read (at most once a minute). A different key in it is set aside in `pendingWellKnown`, with nothing else from that file, until an admin accepts or refuses it. Meanwhile requests signed with the pinned key are heard as before.
- **Approval.** With `approvalRequired` (on by default), an instance we haven't seen before starts `pending`, unless `allowedInstances` names it, and waits for an admin to approve it. A new key waits for an admin either way.

While an instance waits, or signs with a key that waits:

- events it sends are checked and **held**, up to 10,000, and acknowledged; ephemeral ones (see [Queues](#queues)) are dropped instead;
- anything else it asks is refused with `instance_pending_approval`;
- deliveries to it are **parked**, in order (ephemeral ones are dropped), and our users trying to reach it are told it waits for approval. At most 50,000 are kept (the newest), and all of them go after 30 days with nothing new parked; what is lost is recovered once it is approved, by its periodic refresh of what it holds from us.

The admin then decides, in **Manage instance → Federation** or with `yarn cli --federation-trust <domain> approve|reject|accept-key|reject-key [--discard-held]`:

- **approve** or **accept-key**: the held events are applied (or, with `--discard-held`, thrown away), and the parked deliveries are sent;
- **reject**: the instance is refused from then on, and both are thrown away;
- **reject-key**: what was signed with that key is thrown away, and it won't be asked about again. Nothing is sent to the instance until its file shows the pinned key again.

## Signed requests

Every server-to-server request carries:

| Header              | Value                                                             |
| ------------------- | ----------------------------------------------------------------- |
| `Refract-Instance`  | the sender's domain                                               |
| `Refract-Target`    | the receiver's domain, so the request can't be replayed elsewhere |
| `Refract-Date`      | ISO time; refused if more than 5 minutes off                      |
| `Refract-Digest`    | `sha-256=<base64>` of the body                                    |
| `Refract-Actor`     | the user it is made for, when there is one                        |
| `Refract-Signature` | base64 Ed25519 signature over the signing string                  |

The signing string is these, joined with newlines: method, path and query, instance, target, date, digest, actor (empty if none).

A signature is accepted once only; replays within the clock window are refused. Bodies are verified raw and then parsed (`middleware/federationAuth.ts`).

## Checking what arrives

Everything another instance sends is checked in one place, `backend/src/federation/schema.ts`, before anything acts on it: every inbox activity, every request body and route parameter, and every answer to one of our requests. Each has a schema for its shape, the size of every part, and which instance may name each GUID in it:

- the servers, roles, categories, channels and users an instance sends as its own must name it;
- a message is named by its channel's owner, or by its author's own instance;
- a snapshot can't make one of our users a server's owner or a channel's creator;
- friendship and profile changes come only from the person they are about, and name one of our users as the other side.

The checks need no database, so malformed input is cheap to refuse. An activity that fails is dropped before it is de-duplicated or queued (the delivery's answer counts it as `rejected`), a request that fails gets a 400, and an answer that fails is treated as the other instance being unusable. What passes comes back with unknown fields dropped, and handlers only check what needs stored data, such as whether a copy really is the sender's.

Payloads are not encrypted beyond HTTPS: the instance key only signs. Plain HTTP is allowed only on a development instance (`NODE_ENV` other than `production`).

## Two ways instances talk

1. **Synchronous calls**, for things a person is waiting on. The answer, or the other instance's own error, goes straight back to them.
   - Looking someone up.
   - Joining or leaving a server.
   - Sending, editing or deleting a message in a channel owned elsewhere.
   - Loading history.
   - Adding people to, or leaving, a conversation owned elsewhere.
   - Getting a voice token.
2. **Events**, for telling other instances about changes: `POST /federation/v1/inbox` with `{ activities: [...] }`.
   - They are queued in an **outbox** (bee-queue in Redis) and delivered over pooled keep-alive HTTP.
   - Failed deliveries are retried with exponential backoff, as their [lane](#queues) says. A refusal (4xx) is not retried.
   - The receiver checks each activity, de-duplicates by activity id, queues them in its **inbox**, and applies them. Policy is checked again when a job runs, so a newly blocked instance is heard no further. A job that fails 8 retries is set aside in Redis for an admin, and its id released so a resend is taken. Jobs a crashed process was holding are picked up again.
   - Events are ordering-safe: snapshots carry a `version`, users and messages an `updatedAt`, and a copy ignores anything older than what it holds. A deleted message, or a server or conversation its owner deleted, is remembered for a week, so an event sent before the deletion can't bring it back.

### Queues

Activities are queued in **lanes** by what they are about (`backend/src/federation/queues.ts`), each a bee-queue of its own in both the outbox and the inbox, so a backlog in one never holds up another:

| Lane       | Activities                                                        | Retries (outbox / inbox)       |
| ---------- | ----------------------------------------------------------------- | ------------------------------ |
| `users`    | `user.updated`, `friend.*`                                        | 12 / 8, from 2s, doubling      |
| `servers`  | `server.*`                                                        | 12 / 8                         |
| `channels` | `channel.snapshot`, `channel.removed`, `channel.members.declined` | 12 / 8                         |
| `messages` | `message.*`                                                       | 12 / 8                         |
| `live`     | the ephemeral activities                                          | 2 / 2, from 0.5s; 32 at a time |

**Ephemeral** activities (`FEDERATION_EPHEMERAL_ACTIVITY_TYPES`: typing, calls and rosters, presence, ringing and buzzes) are about what's happening now and are kept only in Redis. One older than `FEDERATION_EPHEMERAL_MAX_AGE_MS` (30 seconds) is dropped by the receiver and given up on by the sender, and is never held, parked or set aside. Its age is how long it waited at its sender (by the sender's clock) plus how long in the receiver's queue (by the receiver's), so the two instances' clocks are never compared. Their IDs are remembered for 10 minutes. A later update carries the full state.

Every log entry written while a job is worked on, and when it is given up on, carries the same fields, for monitoring and reports to count and follow by (`LOG_FORMAT` in the [environment reference](../configure/environment.md)):

| Field                   | What it holds                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `queue`                 | the queue and lane, e.g. `outbox:messages`                                                                                                  |
| `job`                   | the job's id in that queue                                                                                                                  |
| `peer`                  | the other instance's domain                                                                                                                 |
| `activity`              | the activity's type; `server.snapshot` or `channel.snapshot` for one built when it is sent, `message.forward` for a channel's held messages |
| `activityId`            | the activity's id, once it has one                                                                                                          |
| `serverId`, `channelId` | what a snapshot or a channel's held messages are about, as they have no activity id until sent                                              |
| `attempt`               | how many earlier tries failed, on a retry                                                                                                   |

Delivery tracking names a delivery's activity the same way (`activityOfJob` in `queues.ts`), so its records and the log agree.

Delivery sits behind a `FederationTransport` interface (`backend/src/federation/transport.ts`), so a persistent socket between instances could replace HTTP later if needed.

Every outgoing request goes through `peerFetch` (`backend/src/federation/http.ts`). From the third connection failure in a row, a peer is left alone for 15 seconds, doubling up to 5 minutes, with the state shared in Redis; any answer clears it. Peers' names are resolved one at a time, so a peer with hanging DNS can't hold up every other lookup.

The queues are processed in the API server (`queueWorkers: inline`, for a single development process) or by workers of their own (`queueWorkers: separate`, which the Docker image always uses): `-w inbox` and `-w outbox`, several of each if wanted. Such a worker announces what it does through a socket.io server with no clients of its own, joined to the API servers through the Redis adapter, so it reaches their clients and can ask them who is connected. The daily prune runs in `-w cron` the same way. Work on a copy of a server or conversation is serialised across every process by a lock in Redis.

### Delivery tracking

Whether the first delivery of something arrived is kept in Redis only (`backend/src/federation/delivery.ts`), for as long as what waits for an instance is (30 days). After that, copies catch up with their owners on their own.

- The inbox answers each activity in a delivery: `queued`, `held` (the sender isn't approved there yet), `ignored` (seen before, or stale) or `rejected` with a reason.
- **Senders.** A friend request or a new message sent to other instances is followed per instance: `pending`, then `delivered`, `retrying`, `unavailable`, `held` (not approved yet) or `failed`. The sender hears each change over `FEDERATION_DELIVERY_UPDATED`, and message pages and outgoing friend requests carry `delivery` for the sender's own messages. Edits, reactions and ephemeral activities aren't followed. The apps show the worst state among the instances as a mark beside the message, worked out once for both (`sdk/src/federationDelivery.ts`). A delivery counts as failed only after its last retry (bee-queue's `failed:fatal`).
- **Admins.** A delivery with trouble is also kept per instance with why (code, message), how many tries, when it is tried next, and the job to send again. Admins list, retry and dismiss them (`/admin/federation/instances/:id/issues`, by key). One goes when its delivery arrives; those with nobody to tell are dropped after 30 days.
- An instance held what we sent until its admin approved us: once it answers a signed request again, those deliveries count as arrived.

### Unreachable instances

Nothing waits for an instance longer than it has to (`backend/src/federation/availability.ts`). Three things can be waiting for one that didn't answer: deliveries being retried, deliveries parked, and messages held for its channels (below). All of them go the moment the instance shows it is there:

- **Any answer to a request of ours** that takes it or refuses it. A retry waiting out its backoff is run at once (each job once only, so an instance that answers while dropping what is sent can't use up every delivery's retries), what was parked is sent, and held messages go. An error of its own (a 5xx, or a 429) shows nothing either way, and its proxy answering for it (502, 503, 504) counts as no answer.
- **A check.** `GET /federation/v1/ping` is a signed request that asks nothing; an older instance has no such route and says so, which is an answer too. An instance that gave no answer is checked two seconds later, then at doubling gaps up to a minute, by whichever process sends (the outbox workers, or the API server with `queueWorkers: inline`), for as long as something waits for it or it is being left alone. A check that gets through sends what waits, but the run of failures only ends when something sent gets through.
- **Hearing from it.** A verified request from an instance says it is running, not that we can reach it, so nothing is released on its word: it is checked (at most every few seconds), and what waits goes when the check gets through.
- **Starting up.** An instance tells those it talks to that it is up (a check of each, in the background). Each one that hears it checks back and sends what it kept, so a restart is over for everyone as soon as it is over, rather than when a retry comes round.

An instance that deliveries have failed to reach for `federation.unavailableAfterMinutes` (default 15), counted from the first failure since anything last got through, is marked unavailable: what is sent to it is parked rather than retried on its own, senders see it waiting, and new friend requests and conversations with its people are refused. From then on the cron worker checks it every `federation.unavailableProbeMinutes` (default 10), as does an admin's "Check now": its well-known file is read again, for a new address or key, and it is asked directly, since a file can be served from a cache in front of an instance that is down.

### Messages held for another instance's channel

A message for a channel another instance owns is that instance's to store, so it is sent there while its writer waits (see [Writing in a channel elsewhere](#how-the-main-flows-work)). When the owner can't take it just then (no answer, or an error that may pass), a client that asks (`queueIfUnreachable` on the send, which the web and mobile apps set) has it held by its own instance instead of handed back (`backend/src/federation/outgoing.ts`):

- It is in no channel yet, and only its writer sees it: with the channel's latest page (`queued`), and over `FEDERATION_QUEUED_MESSAGE_UPDATED` on their devices. The owner decides what is said in its channels, so nobody else is shown a message it hasn't taken.
- Each channel's held messages are sent in the order written, by one outbox job, retried and parked as any delivery is and run the moment the instance answers. A message written while earlier ones wait goes after them, and one for an instance already known to be out of reach is held without being tried, so its writer isn't kept waiting to be told.
- It keeps the GUID it was given, so sending it again is always the same message: the owner stores it once. Should the owner turn out to have stored it (its answer was lost), its event about the message ends the hold.
- One the owner refuses fails with the owner's reason. One that has waited `federation.holdHours` (default 4) is given up on. Either way its writer is told, and can send it again or discard it; a failed one is kept for a day. Its attachments count as in use while it waits.
- Up to 50 per person and channel. Without `queueIfUnreachable` the send just fails.
- Clients show a held message as a row of its own, found again by its GUID or nonce (`sdk/src/queuedMessages.ts`), with **Send again** and **Discard** once it's given up on.

All of it is in Redis, as the queues are.

### Synchronous endpoints (`/federation/v1`)

| Endpoint                                             | Actor | What                                                                                                                                             |
| ---------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /inbox`                                        |       | deliver events (at most 100)                                                                                                                     |
| `GET /ping`                                          |       | asks nothing: whether we are here, after we stopped answering or on its start-up                                                                 |
| `GET /users/:usernameOrGuid`                         |       | one of our users; by GUID, only to an instance holding a copy of them, just sent a request signed as them, or whose signed asker could find them |
| `GET /users/:guid/presence`                          | yes   | current status/device and receiver-specific privacy masks, for an eligible viewer                                                                |
| `GET /media/:guid`                                   |       | the bytes of one of our files                                                                                                                    |
| `GET /media/custom_emoji/:guid`                      |       | verified public emoji bytes; `?metadata=true` describes the file                                                                                 |
| `GET /emoji/:guid`                                   |       | source-verified custom reaction identity and media                                                                                               |
| `GET /invites/:code`                                 | opt.  | what an invite leads to                                                                                                                          |
| `POST /invites/:code/join`                           | yes   | join; answers with the server snapshot and recent messages                                                                                       |
| `POST /servers/:guid/directed-invites`               | yes   | issue a private invitation for one recipient                                                                                                     |
| `GET /directed-invites/:guid`                        | yes   | read an invitation as its sender or recipient                                                                                                    |
| `POST /directed-invites/:guid/accept`                | yes   | accept as its recipient; returns server snapshot and history                                                                                     |
| `POST /directed-invites/:guid/decline`               | yes   | decline as its recipient                                                                                                                         |
| `POST /directed-invites/:guid/cancel`                | yes   | withdraw as its sender after deletion or failed delivery                                                                                         |
| `GET /servers/:guid`                                 | yes   | a fresh snapshot, for catching up                                                                                                                |
| `POST /servers/:guid/leave`                          | yes   | leave                                                                                                                                            |
| `POST /servers/:guid/manage`                         | yes   | a change to the server, or a read of what only we keep, as the actor's roles allow                                                               |
| `GET /servers/:guid/soundboard`                      | yes   | the host's sounds, available only to members of that server                                                                                      |
| `GET /channels/:guid`                                | yes   | a conversation's snapshot and recent messages                                                                                                    |
| `POST /channels/:guid/members`                       | yes   | bring people into a conversation                                                                                                                 |
| `POST /channels/:guid/leave`                         | yes   | leave a conversation                                                                                                                             |
| `GET /channels/:guid/messages?before=&after=&limit=` | yes   | a page of messages: the latest, or bounded by ISO timestamps                                                                                     |
| `POST /channels/:guid/messages`                      | yes   | send a message, under the GUID the sender's instance gave it                                                                                     |
| `PATCH /messages/:guid`, `DELETE /messages/:guid`    | yes   | edit or delete a message                                                                                                                         |
| `POST /messages/:guid/reactions`                     | yes   | add or remove the actor's reaction on the channel owner                                                                                          |
| `POST /voice/route`                                  | yes   | reserve or retrieve a private call's host and shared encryption key                                                                              |
| `POST /voice/verify`                                 | no    | the selected host verifies a current member and obtains the call key                                                                             |
| `POST /voice/live`, `POST /voice/enforce`            | no    | host reports live state to owner; owner delegates durable enforcement to host                                                                    |
| `POST /voice/token`                                  | yes   | a LiveKit token for a server channel or a private call hosted here                                                                               |
| `POST /voice/state`, `POST /voice/afk`               | yes   | a caller's own mute, deafen and AFK, in a call of ours                                                                                           |
| `GET /channels/:guid/activity`                       | yes   | what is open in a voice channel's call; with `?catalog=1`, what it could open                                                                    |
| `POST /channels/:guid/activity`                      | yes   | open, join, leave or end the call's activity                                                                                                     |
| `POST /activity/messages`                            | no    | what pages in an activity sent, in order: to the call's owner, or from it                                                                        |

### Events

| Event                                                   | From                   | Meaning                                                             |
| ------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------- |
| `user.updated`                                          | the user's home        | their public profile changed                                        |
| `friend.requested`, `friend.accepted`, `friend.removed` | the acting user's home | friendships; both instances keep the friendship                     |
| `server.snapshot`                                       | server owner           | the whole server as the receiving instance should see it            |
| `server.soundboard.updated`                             | server owner           | the complete current soundboard, with a monotonic snapshot version  |
| `server.removed`                                        | server owner           | these members left or were removed, or (null) the server is gone    |
| `server.invite.updated`                                 | server owner           | a directed invitation was accepted, declined or cancelled           |
| `channel.snapshot`, `channel.removed`                   | conversation owner     | the same for DMs and group chats                                    |
| `channel.members.declined`                              | a member's home        | it won't have these people of its own in a conversation             |
| `message.created`, `message.updated`, `message.deleted` | channel owner          | messages, sent to the instances of everyone who can see the channel |
| `channel.live.updated`                                  | channel owner          | who is in a call, muted, deafened, AFK or sharing                   |
| `channel.call.ringing`                                  | conversation owner     | someone started a call                                              |
| `channel.call.cancelled`                                | conversation owner     | a call was given up before anyone answered: stop ringing            |
| `channel.call.user`                                     | channel owner          | to a caller's home: they were disconnected, lost access, or moved   |
| `channel.typing.set`                                    | the typist's home      | to the channel's owner: one of its users started or stopped typing  |
| `channel.typing.updated`                                | channel owner          | everyone typing in the channel                                      |
| `channel.buzz.sent`                                     | the buzzer's home      | to the conversation's owner: one of its users buzzed it             |
| `channel.buzz`                                          | conversation owner     | someone buzzed the conversation: shake the screens of yours in it   |
| `user.presence.updated`                                 | the user's home        | their status, and the masks they show the receiver's users          |
| `channel.activity.updated`                              | channel owner          | the activity open in a voice channel's call, or that it closed      |
| `server.calendar.updated`                               | server owner           | an event in its calendar was made, changed or deleted: ask again    |

The last eleven are ephemeral; see [Queues](#queues).

## How the main flows work

**Friends.** Searching for `bob@b.example`, or a user GUID, asks b.example for that user and keeps a local copy, so a friend request works as for anyone. Friend actions with a copy also publish `friend.*` to its instance, which applies them through its own `FriendshipService`. The asker's instance names the friendship with a GUID that both keep; two people asking each other at once become friends, keeping the smaller GUID. Blocks stay local: the other side is only told the friendship ended.

**Joining a server elsewhere.** A pasted invite link (`https://b.example/invite/CODE`) joins with `instance: "b.example"`. The owner adds the user's copy as a member and answers with a snapshot and recent messages, which the home keeps as a copy. From then on the owner sends a fresh snapshot to every instance with members whenever the server's details, layout, roles, overrides or members change (bursts within two seconds coalesced), each instance getting only the channels its members can see.

**Inviting a friend.** The server's owner checks the sender's membership and `create_invites`, and issues a recipient-bound `invite:<owner>:<uuid>`, sent through the DM's owner. Accepting or declining goes through the recipient's home to the server owner, which checks again and admits the recipient only on that explicit acceptance; `server.invite.updated` keeps both people's cards in step. The sender keeps a stable request ID, so a lost reply is retried without a second invite.

**Writing in a channel elsewhere.**

1. The sender's instance names the message `message:<its domain>:<uuid>`. The same client `nonce` always gets the same GUID, so a resend can't be stored twice.
2. The owner checks it as for one of its own users and stores it under that GUID. The same GUID again answers with the stored message; a GUID already used for something else is refused (`guid_conflict`).
3. The owner sends `message.created` to the instance of everyone who can see the channel, the sender's included, which is how it learns of a message whose answer was lost.

Files go as references and stay on the sender's instance ([Media](#media)). When the owner can't be reached, the message is held ([Messages held for another instance's channel](#messages-held-for-another-instance-s-channel)).

**History.** Joining and catching up bring each channel's latest 100 messages (`FEDERATION_RECENT_MESSAGES`); anything held here in the span they cover but missing from them was deleted, and is removed. Reading is served from what's held, since the owner delivers every change. Only when fewer messages are held than a page asks for is the owner asked (`GET /channels/:guid/messages`), at most every half minute per page. A message whose author deleted their account travels with a null `authorGuid`, from the channel's owner only.

**Copies are read-only.** Reads always work. Changes go through only on routes marked `{ allowRemote: true }` in `middleware/permission.ts` (sending, editing and deleting messages, leaving, read state, conversation membership, a call's activity), which forward to the owner or touch only the caller's own state, and on the managed routes below. Everything else, an instance admin's request included, is `409 remote_object_readonly`.

**Managing a server elsewhere.** A member from another instance uses what their roles allow from their own instance, through the same screens and routes (`backend/src/federation/manage.ts`):

1. A route takes part by wrapping its handlers in `managed("name", ...)` and having an entry in `MANAGED_ROUTES` saying which of its parameters, query values, body fields and answer fields are IDs, and of what.
2. For a copy, the asking instance turns every ID into a GUID and sends `POST /servers/:guid/manage` with `{ route, params, query, body }`. A body field the route doesn't list is refused rather than dropped.
3. The owner maps the GUIDs to its own IDs within that server and runs the route's own handlers, permission checks included, as its copy of that person. Being an admin of the asking instance counts for nothing.
4. It answers in GUIDs, with the server as the asking instance should now hold it after a change, which is applied before the person is answered.

Managed: the server's details and pictures, channels and categories, roles and overrides, members (nicknames, kicks, timeouts, bans, voice moves), invite links, the soundboard, calendar events, bots and the audit log. Files (a server icon, a sound) are uploaded to the member's own instance and fetched by the owner (`GET /media/:guid`, signed), which keeps its own copy. A bot stays an account on the owner, which keeps its token and counts its requests; its access follows the creating member's standing there, and is suspended while the owner doesn't federate with their instance. Deleting or handing on the server stays the owner's own instance's to do. An owner too old for managed routes answers `409 federation_manage_unsupported`.

**DMs and group chats.** A conversation is owned by the instance of whoever started it, which sends `channel.snapshot` to the others. Starting it again finds the same one, whichever side owns it; if two instances start the same conversation at once, both keep the older. Bringing people in needs the adder's home to vouch for the friendships, and every member's own instance has the last word on its people: given a conversation it wouldn't put one of its users in, it leaves them out and tells the owner (`channel.members.declined`).

**Calls.**

- **Server voice channels** use their owner's LiveKit.
- **Private calls** are hosted on the instance the caller picks: their own by default, or that of anyone in the conversation (`?host=` on the token request).
  - The conversation's owner checks membership and reserves a call ID, host and encryption key (`POST /voice/route`). Callers at the same moment get the same reservation, and an unanswered one expires after two minutes.
  - Clients ask their home for a token, which asks the host (`POST /voice/token`). A host serving another instance's conversation verifies each joiner with its owner (`POST /voice/verify`). The home checks the host's LiveKit address, room and key, and the join fails on any mismatch.
  - Remote participants use a `FEDERATED` parent token. Live updates go through the owner (`POST /voice/live`), and enforcement is delegated to the host (`POST /voice/enforce`).
  - The key is kept only by the owner and the host, and never appears in live snapshots or socket events.
- **People are named by user GUID** in the room (the LiveKit identity), so every client maps them to its own users.
- **Rosters.** A server's voice rosters are pushed by its owner, with a pull as catch-up (`GET /servers/:guid/live`, as a signed member, at most every 10 minutes per server). A roster copy lasts 15 minutes; the owner re-sends a quiet call's roster after 4 minutes without a push (`FederationEvents.callStillRunning`).
- **Content-Security-Policy.** The web app's CSP lists the voice servers known when the page was served. A page refused a newer one reloads once and joins from there (`frontend/src/lib/voiceServerPolicy.ts`).

**Activities in a server's call.** The instance owning the voice channel keeps what's open, and its catalog is what the call opens from (`backend/src/federation/activities.ts`). Opening, joining, leaving and ending are asked of it (`/channels/:guid/activity`), and every change goes to the instances that can see the channel (`channel.activity.updated`, versioned). Pages are given the owner's user IDs for everyone (`pageIds`), so every copy agrees who's who. A page's messages go to the sender's instance, which delivers to its own people and passes the rest to the owner (`POST /activity/messages`, limited by `federation.activityRequestsPerMinute`); nothing is retried. Each instance adds an activity's origin to its `frame-src` when it first hears of it (kept 30 days after last seen, at most 100).

**Typing, buzzes and presence.**

- The channel's owner keeps who's typing (`channel.typing.set` from a copy, the whole list back as `channel.typing.updated`). Typing expires after 6 seconds and is never replayed.
- A buzz from a copy goes to the owner (`channel.buzz.sent`), which buzzes the other members' instances (`channel.buzz`). Each instance checks blocks and its own cooldown and buzz setting.
- A user's home sends their status only to instances where they have accepted friends (`user.presence.updated`), and the receiver shows it only to those friends, applying status masks. Shared servers and conversations don't grant it.
- Public profile text, colours and custom CSS travel in user lookups and `user.updated`, never in bulk snapshots, and only the user's home can change them.
- Presence is reconciled with signed snapshots on connection and periodically.

### Soundboards and entrance sounds

A member's home instance syncs a server's soundboard, sounds and categories, once with the member's signed identity, and serves its members that copy. The owner pushes changes to instances with members (`server.soundboard.updated`, versioned), and sound files come through the home's media proxy and cache. Snapshots keep the host's sound IDs for entrance-sound preferences and playback, always scoped to the server GUID. A member with `manage_soundboard` elsewhere manages it through the managed routes; the owning instance keeps the sounds.

## Media

Every picture and file is a media object with a GUID, `media:<instance>:<uuid>`, naming the instance that holds its bytes. Wherever one is mentioned between instances it goes as a reference (`IFederatedMediaRef`: GUID, type, extension, file name, size):

- a user's profile picture (`avatar`) and `banner`, held by their home instance;
- a server's `icon` and `banner`, held by the instance that owns it: in its snapshot, and in the preview of an invite to it (`GET /invites/:code`), so the invite shows them, and its inviter's picture, before anyone here has joined;
- a message's `attachments`, held by the instance of whoever sent it.

The instance named in the GUID serves the bytes at `GET /federation/v1/media/:guid` to an instance it trusts, signed as any other request, for media in use (linked to something). A GUID is not taken as proof: an attachment goes only to an instance with someone who can see a channel it was posted in, the same instances its message went to (`FederationAudience`). Pictures, emoji and sounds are public by their address on the holder anyway, so they are served as they are. These requests have their own rate limit, `federationMedia`.

Clients only ever fetch from their own instance, at the usual `/api/v1/media/<type>/<guid>`, with the usual checks (an attachment still needs someone who can see the message). For a copy of another instance's media, the first time someone opens it the instance fetches it from the holder:

- one process fetches each file at a time, and at most a few from each instance at once; others asking wait for it;
- the file must be within the size we accept for its type, and a format shown inline (pictures, audio, video) must begin the way its extension says, or it is refused and not asked for again for a minute;
- a video profile picture's still frame is made here, from the video.

Copies are kept until the cache is pruned: every half hour the cron worker drops cached bytes nobody has opened in `federation.mediaPruneDays` days, then, least recently opened first, until all of them are under 90% of `federation.mediaPruneMaxGb` (both 0, off, by default). The rows stay, and dropped bytes are fetched again when someone opens them. A copy nothing refers to any more goes with the usual media cleanup.

### GIFs and inline emoji

Received GIFs display independently of the receiving instance's GIF search switch and provider credentials. Clients load each gifgooder image from the host its token names. The default image policy allows any HTTPS image host; deployments with a custom CSP must allow those hosts themselves.

| Content             | Cross-instance behavior                                                                                                                                                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unicode emoji       | Original Unicode text is preserved, including skin tones and combined emoji. Appearance follows the client platform.                                                                                                                                                   |
| Custom inline emoji | The message carries the source media GUID, name and image extension. The receiver verifies public emoji metadata with the source and caches its bytes through the signed, type-specific media endpoint. Matching names in local packs cannot replace the source image. |
| KLIPY GIFs          | Tokens retain their path on KLIPY's fixed public media host. Receiving does not require a KLIPY search key.                                                                                                                                                            |
| gifgooder GIFs      | Tokens name the gifgooder host that serves them, with pack and file. Instances relay them unchanged and clients load the image directly from that host over https.                                                                                                     |

Custom emoji support PNG, JPEG, GIF and WebP; animation bytes are retained. Inline images use the receiving instance's existing media limits. Provider credentials are never sent to clients or peers. Code blocks and escaped tokens remain literal text.

First-seen emoji metadata is resolved only from already trusted sources: at most 32 new references per message and four concurrent lookups per backend process, with a one-minute retry cooldown. Cached references need no new lookup. Unresolved images retain a readable label and do not prevent text delivery. Very long messages use labels where portable-token expansion would exceed the wire or database text-size limit.

A custom emoji in a status is sent and resolved the same way, as one token in `statusEmoji`.

A custom emoji from a message with no source identity shows as a label, never as a different local image with the same name. Receiving an image doesn't import its pack or turn on GIF search.

### Reactions

The channel owner applies additions and removals after checking the actor's access, reaction permission, blocking rules and reaction limit. Unicode reactions retain their full grapheme. Custom reactions use the source emoji GUID; numeric emoji IDs are translated to local records and never cross instances. Foreign emoji stay outside local packs, but members can join an existing custom reaction on a message they can see.

Messages and history include a complete reaction snapshot with its own increasing version, separate from text edits. Federation deliveries run through the Bee-Queue messages lane; Redis holds the snapshot sequence and retry state. This makes repeated delivery harmless and prevents older snapshots from restoring removed reactions. Newer removals replace stale local counts. If an uncached custom emoji's source is unavailable, the message and resolvable reactions still arrive; that snapshot can retry the missing identity later.

### Availability and device presence

The home instance combines its live sessions and manual status, then publishes status, mobile platform and privacy masks together. Events and requested snapshots use the same increasing source timestamp, so a delayed phone/online event cannot overwrite a newer desktop, DND, invisible or offline state. The final device disconnect clears online/mobile presence; losing only one of several sessions preserves the remaining device's state.

Connected viewers refresh eligible remote friends every minute and on initial connection, and a member list refreshes missing or stale state. The signed presence endpoint requires an accepted friendship and includes all masks applicable to the receiving instance; a viewer-specific mask cannot overwrite another viewer's view. Failed refreshes expire stale availability after two minutes, and blocked sources clear it immediately. A missing local Redis status cache is rebuilt from live sessions rather than interpreted as a disconnect.

## Keeping copies tidy

- **Refresh on read**:
  - A copy of a server or conversation more than an hour old is refreshed from its owner in the background when someone here lists it.
  - Every hour the cron worker also refreshes copies more than an hour old that someone here is in, the longest waiting first, one at a time and at most 100 of each kind per pass, so a copy nobody has opened still catches up on deliveries that never arrived. A refresh brings the snapshot and latest messages, and for a server its soundboard and voice rosters.
  - A copy of a person more than a day old is refreshed when someone opens their basic profile. Opening a full profile also fetches public profile details before answering, at most once every five minutes, which fills copies created before full profiles were federated. An unavailable home leaves the cached profile usable.
  - All refreshes are throttled per object.
- **Prune**: daily in one API server process, or by hand with `yarn cli --prune-federation`. It removes:
  - copies of servers and conversations none of our users are in;
  - copies of people nothing here refers to, a week after they were last brought up to date.

  Leaving, being removed and the owner deleting something already drop copies straight away; pruning is the safety net. Pruning never removes an instance: the key each signs with stays pinned.

## Wiping an instance

When another instance is recreated with a new database and key, or turns out to be one you don't want, an admin can wipe it. The **Wipe instance data** button is in each instance's dialog on the admin Federation page (`POST /api/v1/admin/federation/instances/:id/wipe`). It deletes:

- copies of its servers and conversations;
- copies of its people, with their memberships, friendships, reactions and profiles;
- every message its people wrote here, including in our own servers and DMs;
- cached copies of its media;
- its held and waiting events, and the instance itself, including the pinned key.

Nothing is sent to the wiped instance. While the wipe runs, the instance is treated as rejected, so it can't recreate copies halfway through. Afterwards it is unknown again: the next contact pins its key and goes through approval, as the first contact did. To keep an instance out for good, add it to `blockedInstances`.

## Running it

Federation is off by default. Whether it runs and who it talks to are the instance's, under Manage instance → Config (applied at once):

- `federation.allowedInstances`: empty, any instance not blocked; otherwise only these
- `federation.blockedInstances`: always refused
- `federation.approvalRequired` (on by default): each new instance waits for an admin, unless the allow list names it
- `federation.mediaPruneDays`: cached copies of other instances' media unopened this long are dropped (0: never)
- `federation.mediaPruneMaxGb`: past this, the least recently opened are dropped (0: no limit)
- `federation.unavailableAfterMinutes`, `federation.unavailableProbeMinutes`: when an instance that doesn't answer is marked unreachable, and how often it is checked from then on
- `federation.holdHours`: how long a message is held for a channel on an instance that can't be reached before it is given up on (default 4)
- `federation.activityRequestsPerMinute`: deliveries of activity messages from each other instance (default 3000)

Things to know:

- The key file is created with mode `0600` on first start. Other instances pin its public half, so losing it (or rotating it) means an admin on every instance you federate with has to accept the new one.
- `BASE_DOMAIN` must be the domain other instances reach you on, and `/.well-known/refract.json` and `/federation/v1` must be served there. The backend serves both; behind a proxy, route them to it as you do `/api`.
- Outside development, only real domain names are federated with, and never at a private address: `alice@10.0.0.5` or `alice@redis` is refused, and so is a public name that resolves to a loopback, private or link-local address. The address is checked as the connection is made, so a name can't pass the check and then resolve elsewhere. People can't make the instance connect into its own network.

### Trying two instances locally

Use the [second-instance setup](../develop/second-instance.md) to run another
persistent development backend in the same checkout, with separate Docker services,
SQLite, configuration and signing key. It provides `setup:second`, `migrate:second`,
`seed:second` and `start:second` scripts in the backend package.

The second frontend (`yarn --cwd frontend start:second`) runs on `localhost:3002`,
which is also its federation identity;
look people up as `alice@localhost:3002`. Enable federation
on the first instance too. Its existing `BASE_DOMAIN` must be reachable; never change
the identity of an instance that already has data.

## By design

- Read state is each instance's own. People only ever sign in at home, so what they have read is kept there; reading a copy of a channel marks it read here and nowhere else.
- Clients use local numeric ids, except for people: requests name them by GUID, so accounts can't be counted through ids. Otherwise GUIDs are for what crosses instances; a client sees them where they help (media URLs, and the `guid` of users, servers, channels and messages), and the smaller ids everywhere else.

## Not yet

@TODO this section

- Profile backgrounds, and badges: showing them, awarding them to people from elsewhere, and managing a server's.
- Pins and polls (a poll arrives as its text only) in shared channels.
- Hiding someone's messages when they are banned (`channel:messages:visibility:changed`), and a hidden message's reason in edits.
- Moderation notices to people from elsewhere.
- Activities in the calls of DMs and group chats shared across instances (a server's voice channels have them).
- Calendar invitations, answering them, and private event reminders for members on another instance.
- Holding edits, deletions and reactions for an unreachable instance: only new messages are held.
- Ending a remote user's calls when they sign out at home. Their voice parent lapses after 12 hours, and permission changes still apply immediately.
