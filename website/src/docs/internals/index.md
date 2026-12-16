# Architecture

How Refract.Chat fits together: the parts of an instance, the server's processes, how a request and an event travel, and how a call is joined. The other internals pages go into each part in depth.

## What an instance is

```mermaid
flowchart TB
  apps["People's apps: web, desktop, mobile and bots"]
  server[Refract server]
  livekit[LiveKit]
  subgraph kept [What the instance keeps]
    db[(MariaDB)]
    redis[(Redis)]
    search[(Meilisearch)]
    media[(Media: disk or S3)]
  end
  relay[Push relay]
  others[Other instances]
  apps -->|HTTPS API and Socket.IO| server
  apps -->|call media| livekit
  server -->|grants and removals| livekit
  livekit -->|signed webhooks| server
  server --> kept
  server -->|sealed pushes| relay
  relay -->|FCM and APNs, to phones| apps
  server <-->|signed federation requests| others
```

- **The Refract server** is one image: the API, Socket.IO and background workers, and the web app's build, which it serves. Everything people's apps do goes through its API and socket, except call media.
- **MariaDB** holds the truth (SQLite in development and tests). **Redis** holds live state, caches and job queues. **Meilisearch** holds a search index rebuilt from the database. **Media** is on the server's disk or in S3, always served through the API.
- **LiveKit** carries calls. The server issues join tokens and decides what each person may publish; LiveKit reports joins and leaves back with signed webhooks.
- **The apps** all use the SDK: the web app in a browser, the desktop app as a shell around it, the mobile app directly. **Bots** use it with a token instead of a sign-in.
- **The push relay** ([Refract-Relay](https://github.com/Refract-Chat/Refract-Relay)) forwards sealed mobile notifications to Google and Apple. **Other instances** talk to this one over [federation](federation-protocol.md).

## Packages and their boundaries

The repository holds one package per part, each with its own dependencies; it isn't a Yarn workspace. Where things go inside each is in [Project structure](../develop/project-structure.md).

| Package    | Responsibility                                                         | Boundary                                                                                                                                |
| ---------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `sdk`      | REST client, socket lifecycle, shared contracts and permission helpers | Must remain usable without React, Express or Sequelize.                                                                                 |
| `backend`  | Authentication, authorisation, persistence, REST and socket delivery   | Routes compose middleware and controllers; services implement data and domain operations. Models and migrations own database structure. |
| `frontend` | React views, application state and browser adapters                    | Use SDK contracts and endpoints. Keep rendering in components, reusable behaviour in hooks, and non-React helpers in `lib`.             |
| `electron` | Desktop windows, native integration and preload bridge                 | Expose native capabilities through the preload bridge; keep the renderer independent of Node APIs.                                      |
| `mobile`   | The Expo app: screens, native modules, push and calls                  | Use SDK contracts and endpoints directly. A change to native code needs new builds, not only an over-the-air update.                    |

The SDK is the shared contract source. Add API and socket contracts there before updating producers and consumers. Do not create a second shared `types` directory. Persisted permission bits are append-only: never reorder or reuse an existing bit.

Backend service methods do not uniformly enforce authorisation. Every new entry point must use the appropriate middleware and domain checks; do not assume a database lookup implies access. Keep request parsing and response formatting in controllers and reusable database operations in services.

`SocketProvider` owns the frontend socket connection. The SDK owns connection replacement and listener replay. Components subscribe through the SDK's socket manager and return the subscription's cleanup function from their effects. Ordinary and catch-all subscriptions survive replacement until explicitly removed. Registering the same function for the same event is idempotent; the returned cleanup removes that subscription.

The chat route loads lazily inside the authenticated route and error boundary. Keep its loading fallback visible and avoid introducing an eager import of `ChatArea` elsewhere, which would undo that split.

## Backend processes

```mermaid
flowchart TB
  subgraph image [The server image, run by pm2]
    web["web: API, Socket.IO, webhooks"]
    cron[cron]
    inbox["inbox, two of them"]
    outbox["outbox, two of them"]
    status["status: loopback 8781"]
  end
  web --> stores[(MariaDB, Redis, Meilisearch)]
  cron --> stores
  inbox --> stores
  outbox --> stores
```

Every process is `src/index.ts -w <role>` (`backend/ecosystem.config.cjs` lists them), and `yarn cli --<task>` runs the same entry point once and exits. A process connects to Redis, checks the environment and loads the instance's settings, needs `BASE_DOMAIN`, and refuses to start until the database has an account.

| Process           | What it does                                                                                                                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `web`             | The REST API and Socket.IO, and LiveKit's webhooks on their own internal port. It clears Redis's live state before it serves. It also reconciles calls with LiveKit every ten seconds or so, awards automatic badges, sends calendar reminders, keeps the search index connected and works out mobile pushes |
| `cron`            | Scheduled clean-up: abandoned media, the search index's hourly catch-up and daily prune, federation's daily tidy, hourly refresh and per-minute retry of unreachable instances, and cached remote media                                                                                                      |
| `inbox`, `outbox` | Federation's incoming and outgoing deliveries, two of each. They have nothing to do until federation is on                                                                                                                                                                                                   |
| `status`          | Answers `GET /status` on loopback with every process's state and the web server's readiness. It needs neither the database nor Redis, so it answers while they're down                                                                                                                                       |

In development, `yarn start` runs only `web`, which then works the federation queues itself (`FEDERATION_QUEUE_WORKERS=inline`). Nothing runs the `cron` jobs, so start `-w cron` by hand when working on one.

## Request and event flow

```mermaid
flowchart TB
  app[App] -->|HTTPS| route[Route and middleware]
  route --> controller[Controller]
  controller --> service[Service]
  service --> model[(Models)]
  controller -->|emit| socket[SocketService]
  socket -->|Redis adapter| io[Socket.IO, every process]
  io -->|event| manager[SDK SocketManager]
  manager --> store[Frontend store]
  store --> ui[Components]
```

- **A request** passes middleware for sign-in, rate limits, membership and permissions, then a controller that validates it and calls services, which own the database and domain logic. Services don't check authorisation themselves, so every route needs its own checks. See [Project structure](../develop/project-structure.md#backend) and [the service layer](backend/service-layer.md).
- **Permissions** are deny-first bitmasks over roles, categories and channel overrides, cached in Redis and invalidated when any of those change. See [Permissions](backend/permissions.md) and [Permission caching](backend/permission-caching.md).
- **Events** go out after the write commits. Socket.IO runs over a Redis adapter (`backend/src/services/socketCluster.ts`), so any process, a worker with no clients of its own included, can reach any connected socket. Sockets join rooms for their user, session and servers. See [Socket events](../extend/socket-events.md).
- **The apps** receive them through the SDK's `SocketManager`, which reconnects and re-attaches listeners. In the web app, each domain's store declares the events it follows, and components read only the slice they show. See [Frontend data stores](frontend/data-stores.md).

## Joining a call

```mermaid
sequenceDiagram
  participant App
  participant Server as Refract server
  participant LK as LiveKit
  App->>Server: GET /api/v1/livekit/token/:channelId
  Server->>Server: signed in, a member, may connect?
  Server-->>App: entry token: 30 seconds, grants nothing
  App->>LK: connect
  LK->>Server: participant_joined (signed webhook)
  Server->>Server: recheck sign-in, account, permissions
  Server->>LK: grant listening and the allowed sources
  App->>LK: publish microphone
  loop every ten seconds or so
    Server->>LK: list rooms, repair and enforce
  end
```

Access isn't trusted to the app: a role or permission change updates LiveKit at once, unpublishing what someone may no longer send and removing them if they can no longer connect, and the reconcile loop repairs missed webhooks. Call media is end-to-end encrypted by default, with a key per call that LiveKit never sees. See [Voice authorisation](voice-authorization.md), [Voice & LiveKit](../configure/livekit.md) and [LiveKit](backend/livekit.md).

## Data and storage

- **The database** is Sequelize over MariaDB, or SQLite in development and tests. Models, migrations and seeders are plain JavaScript in `backend/`.
- **Redis** (`backend/src/redis/`) holds presence, call and read state, activity sessions, the permission cache, sign-in handoffs, OAuth state, locks and error tracking. The API server clears it on start except for its job queues (`refract:*`) and federation's deliveries (`federation:*`), so it needs a database of its own.
- **Meilisearch** holds message ids and text, never the truth: every result is checked against the database and the searcher's permissions. See [Message search](search.md).
- **Media** is on disk under `DATA_DIR` or in S3, and always served through the API, which checks access to private attachments. See [Private media](private-media.md) and [Media storage](../install/storage.md). `DATA_DIR` also holds the instance's keys.

## Configuration

What the operator decides, and what needs a restart, is the environment. Everything an instance's admins may change is a key in the SDK's `CONFIG_KEYS`, saved in the database and applied in every process as soon as it's saved (`ConfigStore` hears changes over Redis). See [Configuration](configuration.md), the [environment reference](../configure/environment.md) and [instance settings](../configure/app-config.md).

## Federation

Each instance is named by its domain, and every user, server, channel and message ID (a GUID) names the instance that owns it. Only the owner changes an object; others keep copies. Instances find each other through `/.well-known/refract.json`, sign every request with their own key, and queue deliveries through the inbox and outbox workers. See [Federation protocol](federation-protocol.md) and, for running it, [Federation](../extend/federation.md).

## Frontend runtime

The web app's providers, outermost first: `AuthProvider`, `SocketProvider`, `PreferencesProvider`, `NotificationSettingsProvider`, `DataBootstrap` (startup loads, and the bridge that feeds the stores), `ThemeProvider` and `LivekitProvider`. App-wide side effects are small `*Bridge` components inside them. How it looks is [Fusion](frontend/fusion.md), with blur and motion kept to [a budget](frontend/effects.md).

### What loads when, and what runs off the main thread

The page's first download is kept to what every visit needs; the rest loads when it is first used.

- **The voice stack loads with the first call.** Nothing loaded at startup imports `livekit-client` or `@livekit/*` for anything but types. Runtime use goes through `lib/voice/engine.ts`, loaded by `loadVoiceEngine()`: joining awaits it beside the token, so code that runs once a room is up may call `voiceEngine()` synchronously (a screen share's picker must open inside the click). `prefetchVoiceEngine()` starts the download when the app is idle or a voice channel is pointed at. The room is `CallRoom` (`components/LiveKitBridge.tsx`), published to `lib/voice/activeRoom.ts`; track source names come from `lib/voice/sources.ts`, and the microphone chain's state from `lib/micProcessorState.ts`, so neither loads livekit. A new import of livekit's values from anything the shell loads puts it back in the first download.
- **Rarely used screens are lazy.** The sign-in, reset, setup and interstitial pages (`ProtectedRoute`), the pages reached from emailed links, and the dialog hosts mounted in `App` (`ModerationDialogs`, `ServerSettingsHost`, `ServerActionDialogs`, the desktop share picker) load just after the app first draws. Their `request*` functions live in the same modules, which the shell imports, so a request made later reaches a mounted host.
- **Heavy work runs in a worker.** `lib/workers/rpc.ts` is the standard way: the worker `expose`s an object of functions, the page `connect`s to it and awaits them, with plain data both ways. The spellchecker is the example: `lib/spellcheck.worker.ts` downloads and indexes the dictionary and answers checks and suggestions; `lib/spellchecker.ts` keeps each word's verdict, so a word seen before is underlined at once and only new words wait. Reach for a worker when something takes more than a frame and needs no DOM.
- **Audio runs on the audio thread.** The microphone chain's gate, denoiser and filters are worklets already. The speaking rings of other people come from `lib/transmitMeter.worklet.js`, one per remote microphone, which posts only when it starts or stops hearing them (`hooks/useTransmitting.ts`); nothing polls on a timer during a call. LiveKit's own connection (`RTCPeerConnection`) cannot leave the main thread, and its end-to-end encryption already runs in its worker.

Data loading and socket events follow [Frontend data stores](frontend/data-stores.md); blur and animation follow [Glass, blur and motion](frontend/effects.md).

## Desktop and mobile

- **The desktop app** is an Electron shell around the web app's build, served from its own origin (`refract://app`). The page reaches native features only through the preload bridge. See [Desktop app](desktop.md).
- **The mobile app** is Expo and React Native, using the SDK directly, with native modules for calls, background calls and encrypted notifications. See [Mobile app](mobile.md) and [Mobile push notifications](mobile-push.md).

## Features

How each feature works is in its own page: [messages](features/messages.md), [notifications](features/notifications.md), [people](features/people.md), [servers](features/servers.md), [voice and streams](features/voice.md), [soundboard](features/soundboard.md), [activities](features/activities.md), [calendars](features/calendar-events.md) and [profiles and badges](features/profiles-and-badges.md).
