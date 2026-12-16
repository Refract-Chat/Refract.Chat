# Frontend data stores

The app's data lives in small **stores** in `frontend/src/lib/stores/`, one per domain. Each store says which socket events it follows; one **bridge** registers them all; **readers** subscribe to just the slice they show. A change renders only the components showing that slice. There is no app-wide data context.

## The stores

| Store (`lib/stores/`)     | Holds                                                                                              | Read through (`hooks/`)                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `userStore`               | Everyone known: their record (names, pictures, instance) and, apart from it, their status          | `useUsers.ts`, `usePresence.ts`, `useDisplayName.ts`                   |
| `serverStore`             | The servers this user is in, without their members                                                 | `useServers.ts`; changes go through `lib/serverActions.ts`             |
| `serverMemberStore`       | Each server's members: user id, nickname, roles, timeout                                           | `useServers.ts`, `usePermissions.ts`                                   |
| `roleStore`               | Each server's roles                                                                                | `useServerRoles` in `useServers.ts`                                    |
| `channelStore`            | Each server's channels and categories as this user may see them, with masks; the layout save queue | `useChannels.ts`; changes go through `lib/channelActions.ts`           |
| `voiceAccessStore`        | Voice channels this user was moved into without access, while the access lasts                     | `usePermissions.ts`                                                    |
| `conversationStore`       | Direct messages and groups: members (with copies of each person), last activity, hidden, blocked   | `useConversations.ts`; changes go through `lib/conversationActions.ts` |
| `selectionStore`          | Which server and channel are open                                                                  | `useSelection.ts`                                                      |
| `appStore`                | The workspace's startup load and the open server's load, each with an error and a retry            | `useAppStatus.ts`                                                      |
| `unreadStore`             | Unread and mention counts, per-server totals, read positions, recent server activity               | `useUnread.ts`; reading goes through `lib/unreadActions.ts`            |
| `messageStore`            | Each channel's messages: a bounded window of history, its pins, how its load is going              | `useMessages.ts`, with `lib/messageActions.ts`                         |
| `friendStore`             | Friends, requests both ways and blocks, naming the other person by id                              | `useFriends.ts`                                                        |
| `federationDeliveryStore` | Where this user's friend requests and messages stand at other instances                            | `useFederationDelivery.ts`                                             |
| `profileStore`            | Full profiles                                                                                      | `useUserProfile.ts`                                                    |
| `channelMemberStore`      | Who can view a channel                                                                             | `useChannelMembers.ts`                                                 |
| `typingStore`             | Who is typing, by channel                                                                          | `components/TypingIndicator.tsx`                                       |
| `soundboardStore`         | Each server's sounds                                                                               | `useServerSoundboard.ts`                                               |
| `calendarStore`           | Each server's calendar badge                                                                       | the calendar components                                                |
| `calendarInvitationStore` | This user's event invitations                                                                      | `useCalendarInvitations.ts`                                            |
| `liveChannelStore`        | Who is in each call                                                                                | `useLiveChannels.ts`                                                   |
| `instanceStore`           | What the instance offers and allows: limits, GIFs, activities, server creation                     | `useInstanceConfig.ts`                                                 |
| `approvalStore`           | Accounts waiting for approval, for administrators and moderators                                   | `usePendingApprovals` in `useInstanceConfig.ts`                        |
| `emojiStore`              | The instance's custom emoji packs                                                                  | `useEmojiPacks.ts`                                                     |
| `peerStore`               | Settings held about other people: masked status, muting, call volume, notes, tags                  | `usePeerSettings.ts`                                                   |

Each store's `events` lists the socket events it follows; `lib/stores/dispatch.ts` maps every event to who answers it.

The signed-in user and their own status come from AuthContext, through `hooks/useCurrentUser.ts`; account actions are `hooks/useAccountActions.ts`. `components/SelfUserBridge.tsx` keeps AuthContext's record current from the socket and gives `userStore` that record.

**`components/DataBootstrap.tsx`** loads the workspace (`appStore.startup`), the open server (`appStore.serverLoad`) and the open channel's messages, joins the open channel's socket room, and remembers the last place on this device. It follows `selectionStore`, and moves the selection itself when it must (the first channel of a server just opened, a channel that went away).

- **Split panes:** readers that mean "the open server" or "the open channel" use `hooks/useSelection.ts`. A split pane wraps its conversation in `ConversationScope`, so the same components answer for the pane.
- **People are stored once.** Server members and friend rows keep only the other person's id, and readers take the person from `userStore`. Conversations keep copies of their members for the SDK's title and avatar helpers; `conversationStore` redraws their names and pictures, never their status.
- **Cross-store effects go through listeners:** `serverStore.onLeave` and `conversationStore.onLeave` tell `DataBootstrap` to step out of what this user left, `voiceAccessStore.onRevoke` drops a channel's messages, and `peerStore.onMuteChange` makes `unreadStore` count again.
- **18+ channels:** the warning is `hooks/useNsfwGate.ts`. Accepting it lasts until something else is opened (`selectionStore.nsfwConsent`), or in a split pane while the pane shows the channel.

## The parts

Typing is the smallest complete example: `lib/stores/typingStore.ts` and `components/TypingIndicator.tsx`.

| File                              | What it is                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `lib/stores/dataStore.ts`         | The `DataStore` interface, `createKeyedStore`, and `batchStores`                                                              |
| `lib/stores/dispatch.ts`          | `SOCKET_EVENT_OWNERS`, who answers each socket event, and `dispatch`, which applies one event to every store following it     |
| `lib/stores/fetchScheduler.ts`    | The one place stores ask for something to be read again                                                                       |
| `lib/stores/index.ts`             | `dataStores`, the list of every store; the one place a new store is registered                                                |
| `components/DataStoresBridge.tsx` | Subscribes once per event any store follows, hands each to `dispatch`, and clears every store when the signed-in user changes |
| `hooks/useStoreValue.ts`          | How a component reads one entry of a store                                                                                    |

### A store

A plain module, with no React in it, holding its data in a `createKeyedStore` keyed by whatever readers ask for (a channel id, a user id). It exports one object with:

- **`subscribe` and `get(key)`:** what readers need. `createKeyedStore` provides both.
- **Methods that describe what happened**, such as `replace(channelId, typists)` or `invalidate(channelId)`, rather than a general `set`.
- **`events(session)`:** the socket events it follows, as `{ [event]: handler }`. The session carries the signed-in user's id.
- **`clear()`:** for sign-out and account switches. It empties everything the store keeps, timers and requests in flight included.
- **For data fetched over the API:** `load(key)`, with one request in flight per key.

```ts
function events({ userId }: StoreSession) {
  return {
    [SocketEventType.CHANNEL_TYPING]: (data: { channelId?: number; typing?: IChannelTypingUser[] }) => { … },
    [SocketEventType.CHANNEL_MESSAGE_ADDED]: (data: { message?: { channelId?: number; createdBy?: number } }) => { … },
  };
}

export const typingStore = { subscribe: typing.subscribe, get, replace, remove, events, clear };
```

Write the functions at module level and gather them into the exported object at the end: handlers that call `typingStore.x` inside its own definition confuse TypeScript's inference.

`createKeyedStore(same)` skips a `set` that `same(old, new)` says changes nothing, `batch` turns several changes into one notification, and `clear` bumps `generation`. Stores are unit-tested with Node's test runner, events included: `typingStore.events({ userId: 1 })[SocketEventType.CHANNEL_TYPING](payload)`.

### The bridge and the dispatcher

`DataStoresBridge` collects every store's `events(session)`, subscribes once per event through the SDK socket manager, re-subscribes if the socket or user changes, and on a user change clears every store and the scheduler. `DataBootstrap` mounts it; a regression harness that tests a store's hook without `DataBootstrap` mounts it itself (`tests/regression/async-hooks-harness.tsx`).

`dispatch` runs every store's handler for an event inside `batchStores`, so readers are told once, after all of them have changed. Stores see a shared event in the order of `dataStores`, and a handler that throws does not keep the event from the others.

`SOCKET_EVENT_OWNERS` gives every SDK event an owner: `stores`, `ui` (a side effect a bridge or component subscribes to itself, such as a sound or a toast) or `client` (sent, never received). A new event fails the type check until it has one, and a unit test checks that every `stores` event has a store following it.

Why one bridge rather than readers or stores subscribing themselves:

- **Events keep arriving when nothing is on screen.** Readers mount and unmount as people move around; the bridge stays mounted, so a store is current when a reader appears.
- **One listener per event per store,** not one per mounted reader, each with its own copy of the state.
- **The listening has a lifetime:** it starts with the signed-in session, is cleaned up, and clears every store when the user changes. A store subscribing at import time would run before sign-in and outlive sign-out.
- **It is not a context.** The bridge renders nothing and provides nothing, so an update renders only its readers.

Other `*Bridge` components in `App.tsx` (notifications, the desktop badge, voice moves, AFK) are side effects that need React state, so they stay components. If a store's handler would need React state, the logic belongs in a reader, or the store should hold that input itself.

### The readers

The smallest component that shows the data reads it with `useStoreValue`:

```tsx
const typingIds = useStoreValue(typingStore, channelId, NO_TYPISTS);
const entry = useStoreValue(channelMemberStore, channelId); // undefined until there is one
```

Keep the reader small: `TypingIndicator` exists so that typing redraws one line, not the message list. Turn ids into names at the reader (`useUserLookup()`, `useDisplayName()`), and read status separately (`hooks/usePresence.ts`), so a status change renders only what shows that status.

### Reading again: the scheduler

A store never fetches inside an event handler. It applies what the event carries and, where something must be read again, **invalidates** a named resource (`fetchScheduler.invalidate(RESOURCES.unread)`, or with a key, `RESOURCES.calendar, serverId`). However many invalidations arrive while one waits, the resource is read once; one arriving during the read reads it once more afterwards. `RESOURCES` names them all, so a store can invalidate another's without importing it.

| Resource              | Key        | Read by                                | Waits  |
| --------------------- | ---------- | -------------------------------------- | ------ |
| `servers`             | -          | `serverStore` (every server's members) | 50 ms  |
| `unread`              | -          | `unreadStore`                          | 750 ms |
| `calendar`            | server id  | `calendarStore`                        | 50 ms  |
| `calendarInvitations` | -          | `calendarInvitationStore`              | 100 ms |
| `channelMembers`      | channel id | `channelMemberStore`, for a stale list | 200 ms |
| `liveCalls`           | -          | `liveChannelStore`, after a reconnect  | 250 ms |

### Permissions and access

What someone may do in a server arrives in parts, each by its own event, so no change makes every member read everything again:

| What                      | Event                         | Sent to                                        | Applied by                                |
| ------------------------- | ----------------------------- | ---------------------------------------------- | ----------------------------------------- |
| The roles themselves      | `SERVER_ROLES_UPDATED`        | Every member                                   | `roleStore`, `serverMemberStore`          |
| Who holds which role      | `SERVER_MEMBER_ROLES_UPDATED` | Every member                                   | `serverMemberStore`, `channelMemberStore` |
| Channels seen, with masks | `SERVER_CHANNELS_UPDATED`     | Each member, with their own list               | `channelStore`                            |
| Whether the server shows  | `USER_PERMISSIONS_CHANGED`    | Only the members whose access may have changed | `channelStore`                            |

`hooks/usePermissions.ts` works permissions out from this user's roles (`serverMemberStore.own()`) and each channel's mask. A `USER_PERMISSIONS_CHANGED` with `visible: false` drops the server; either way it invalidates what was counted over the channels this user could see (`unread`, `calendar`, `calendarInvitations`).

## Adding a domain

1. **Write the store** in `lib/stores/`, on `createKeyedStore`, keyed by what readers ask for. Reuse SDK logic where it exists: the typing store wraps the SDK's `createTypingTracker`, which mobile also uses.
2. **Give it its events** in `events(session)`, and make `clear()` empty everything it keeps. Where an event has an SDK parser (`parseMessageEvent` for message events), read the payload with it.
3. **Register it** in `dataStores` (`lib/stores/index.ts`); its place decides when it sees a shared event.
4. **Write the readers** with `useStoreValue`, in the smallest component that shows the data, or a `hooks/use<Domain>.ts` wrapper where several share a derived value. A load at startup or when a server or channel opens goes in `DataBootstrap`.
5. **Test it** in the existing unit file for its area (`tests/unit/README.md` says which). The `data stores` tests in `profileStyle.test.ts` feed every store's events empty payloads, so handlers must cope with missing fields.

## Rules that keep it correct

- **Replace, never mutate.** A changed entry is a new object or array, so `useSyncExternalStore` notices.
- **Unchanged data keeps its identity.** Pass `createKeyedStore` a `same` check, so an update that changes nothing tells no one.
- **Return one constant for "nothing"**, such as `NO_TYPISTS`. A new `[]` from `get` on every call makes `useSyncExternalStore` render forever.
- **Never fetch in a handler; invalidate.** If an event does not carry what changed, change the event (in the SDK, then the backend) rather than refetching on it.
- **Socket events reach a store only through its `events`.** Readers may call `load`; code that has just changed data through the API may mark it stale (`profileStore.invalidate`).
- **Handlers cope with anything.** Payloads are untyped at runtime: read them with optional chaining and `Number(...)`, and ignore what doesn't fit.
- **Guard async answers.** Compare the store's `generation` before and after a request, so a request sent before a sign-out cannot fill the next session; where a newer request should win, a per-key revision drops the older answer (`channelMemberStore.load`).
- **An older answer never undoes a newer one.** `userStore` keeps names and pictures from the copy updated last (`updatedAt`), and a live status over one from a list asked for before it: take `userStore.mark()` before the request and pass it to `add`.
- **Keep the empty state honest.** Show "loading" only before the first answer; a refresh keeps showing the previous data.
