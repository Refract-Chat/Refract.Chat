# Design decisions

The rules Refract.Chat's code follows, and why. A change that breaks one should say why in its pull request. How the parts fit together is in [Architecture](../../internals/index.md).

## The SDK is the shared contract

- **One set of shared types.** Every shape the server and the apps agree on (API requests and responses, socket events, permissions, preferences) lives in `sdk/src/types/`. Don't create another shared `types` directory, and import from the SDK rather than redefining a shape. Types only the backend uses (its config, the Express `Request` augmentation, Redis) go in `backend/types/`.
- **Contracts change in the SDK first,** then in the backend that produces them, then in the apps that use them.
- **No framework code.** The SDK stays free of React, Express and Sequelize so it runs in browsers and Node.js alike. Logic both sides need (permission maths, mention and GIF token parsing, profile CSS compilation, notification rules) belongs in it, not duplicated.
- **The apps call the API through it.** The web app's client is the SDK singleton, `import { api } from "@refract-chat/sdk"`, with its endpoint wrappers in `sdk/src/endpoints/`. Don't make raw `fetch` or `axios` calls in components or contexts.
- **Permission bits are stored,** in roles and channel overrides (`sdk/src/permissions.ts`, `permissionCatalog.ts`). They are **append-only: never reorder or reuse a bit.**
- **The push relay takes its contract from the published SDK.** The relay ([Refract-Relay](https://github.com/Refract-Chat/Refract-Relay)) is its own repository, and pins an SDK version for `sdk/src/pushRelay.ts` and the relay shapes in `types/push.ts`. A change there reaches it only after an SDK release and a pin bump, and must stay compatible with the relay already deployed.
- **The SDK is published, nothing else is.** CI publishes `@refract-chat/sdk` to npm at the release's version (`sdk:publish`), so leave its `version` at `1.0.0`. Only `dist/` and `src/` ship, which `yarn --cwd sdk check:package` enforces. Every other package is `private`.
- **The apps hold a copy of it.** Yarn Classic copies `../sdk` into each package's `node_modules`, so building the SDK alone doesn't update them: run `./sync-sdk.sh` (or `./relink-sdk.sh` when its dependencies change). See [Getting started](../getting-started.md#changing-the-sdk).

## Backend

A request goes `routes/api/*.ts` → middleware → `controllers/*.ts` → `services/*.ts` → `models/*.js` (Sequelize).

- **Routes** (`src/routes/api-v1.ts` mounts everything under `/api/v1`) compose middleware: `authorizeJwt()`, `ensureRateLimit({ type })`, `requireServerMembership()`, `serverPermissionsRequired([...])`, `channelPermissionsRequired([...])`.
- **Controllers** are static classes: they parse and validate the request, call services, reply with `sendSuccess` / `sendError` (`src/lib/responseHelper.ts`), and emit socket events through `SocketService`.
- **Services** are static classes holding the database access and domain logic, with no Express in them. They return `null` for not found and throw for the exceptional, use transactions for multi-step writes, and have `transformTo*` methods for response shapes.
- **Authorisation isn't enforced uniformly inside services.** Every new endpoint needs the right middleware and checks of its own: a database lookup succeeding doesn't mean the caller may see the result.
- **Permissions are deny-first bitmasks** (`BigInt`), resolved and cached in Redis (`services/permission.ts`, `redis/permissionCache.ts`). Invalidate the cache when roles, members or channels change. See [Permissions](../../internals/backend/permissions.md) and [Permission caching](../../internals/backend/permission-caching.md).
- **Redis holds live state**: presence, read state, voice grants, OAuth state and more (`src/redis/`).
- **A route someone from another instance may use**, because their roles in a server here allow it, has its handlers wrapped in `managed("name", ...)` and an entry in `MANAGED_ROUTES` (`src/federation/manage.ts`) naming which params, body fields and answer fields are IDs. Their home instance passes the request to the owner, which runs the same handlers. A new such endpoint needs both, or a copy refuses it. See "Managing a server elsewhere" in [Federation protocol](../../internals/federation-protocol.md).
- **Socket.IO handlers** are in `src/routes/socket/socket.ts`; event names and payloads are `SocketEventType` in the SDK.
- **Models and migrations** are plain JavaScript (`models/`, `migrations/`, `seeders/`; connections in `config/config.json`): SQLite for development, tests and E2E, MariaDB through `DATABASE_URL` in production. The schema starts with `20261216000000-baseline.js` and one `create-<table>` migration per table after it. Change the schema with a new migration, never by editing these.
- **Media** is stored on disk or in S3 (`services/media.ts`).

### Configuration

The environment (`.env`) holds what the operator decides and what needs a restart: storage, ports, secrets, the upload ceiling. Everything an instance's admins may change is a key in `CONFIG_KEYS` (`sdk/src/configKeys.ts`), saved in `ConfigValues` and read through `ConfigLibrary` (`src/lib/config.ts`). **Add a setting by adding a key there:** the admin Config page is generated from `CONFIG_KEYS` and `CONFIG_PAGES`, so it appears on its group's page with no UI work. See [Configuration](../../internals/configuration.md).

## Web app

- **Where code goes:** rendering in `components/`, reusable React behaviour in `hooks/`, helpers without React in `lib/`. See [Code style](code-style.md#web-app) for the conventions.
- **Routing** (`App.tsx`): `/oauth/:provider/callback`, `/verify-email`, then the protected `/` (`ChatArea`, lazy-loaded) and `/invite/:code`. **Keep `ChatArea` lazy**: don't import it eagerly anywhere else. The desktop app (`refract://app`) uses `HashRouter`.
- **Providers** in `App.tsx`, outermost first:

  ```text
  AuthProvider
    SocketProvider              ← owns the socket connection (the SDK reconnects and replays listeners)
      PreferencesProvider
        NotificationSettingsProvider
          DataBootstrap         ← startup loads; mounts the store bridge (data lives in lib/stores)
            ThemeProvider
              LivekitProvider   ← the call's room, devices and quality settings
  ```

  App-wide side effects are small `*Bridge` components mounted inside the providers (such as `MessageNotificationsBridge` and `VoiceMoveBridge`). Dialogs that must outlive the menu that opened them (`ServerSettingsHost`, `ServerActionDialogs`, `ModerationDialogs`) are mounted once in `App`.

- **Socket subscriptions** go through the SDK's socket manager, and each effect returns the subscription's cleanup function.
- **App data lives in stores** in `lib/stores/`, one per domain, each declaring its own socket events. `lib/stores/index.ts` registers them, and the one `DataStoresBridge` (mounted by `components/DataBootstrap.tsx`) wires them to the socket. Read the smallest slice from the smallest component, with `useStoreValue` or a `hooks/use*` wrapper: there is no app-wide data context. A new domain gets its own store; follow [Frontend data stores](../../internals/frontend/data-stores.md) (typing is the reference example). Messages are `messageStore` and `lib/messageActions.ts` (`hooks/useMessages.ts`), one entry per channel shared by the main view and a split pane. Startup, server and open-channel loads belong in `DataBootstrap`.
- **Display names**: `const getDisplayName = useDisplayName()` (`hooks/useDisplayName.ts`), then `getDisplayName(userId, serverId)`, which handles per-server nicknames. People's records come from `hooks/useUsers.ts` and their status from `hooks/usePresence.ts`, both backed by `lib/stores/userStore.ts`.
- **Voice**: `RtcSessionController` (`sdk/src/rtcSession.ts`, shared with the mobile app) owns the room's setup and teardown; `LiveKitBridge` bridges room events into `LivekitContext`.
- **Fusion is the only interface.** Its palette is CSS variables in `src/styles/theme.css` and `styles/fusion-glass.css`, in the `palette` cascade layer. `ThemeContext` applies each person's colour theme (the `colorTheme` preference, `lib/colorThemes.ts`, in the same layer), then their own colour CSS (`colorCss`, `lib/colorCss.ts`) over it. Profile styling is in `styles/profile.css` and `components/profile/layouts.ts`. Blur and animation are kept to [a budget](../../internals/frontend/effects.md).
- **What a setting does goes behind an `InfoHint`** (`ui/info-hint.tsx`) beside its name, not in a paragraph under it. Warnings and consequences stay visible. Don't put it inside a `<label>` that wraps its control.
- **A failed action is never only logged.** When something the person did fails, call `reportFailure(error, "Couldn't pin that message.")` (`lib/reportFailure.ts`): a toast in the API's words (`toApiErrorResponse`), or the fallback, and one log line in the same shape everywhere. Background work that retries or catches up later only logs.

### User preferences

Preferences are saved to the account (`user.preferences` JSON) through `PreferencesContext`: loaded on sign-in and sign-out, and saved 800 ms after the last change. Their type is `IClientPreferences` in the SDK (`IUserPreferences` in `PreferencesContext.tsx`).

To add one, add its key and type to `IClientPreferences`, a default to `DEFAULT_PREFERENCES` in `PreferencesContext.tsx`, then use `const { preferences, updatePreferences } = usePreferences()`. To act on the values loaded from the server, watch the `version` field (it increments on sign-in and sign-out) rather than `preferences` itself, as `LivekitContext` does.

## Desktop app

The page never touches Node.js: native features are exposed only through `electron/src/preload/preload.js`, typed in `frontend/src/electron.d.ts`, with helpers in `frontend/src/lib/electron.ts`. Local control (Stream Deck Control, off by default) is a WebSocket on `127.0.0.1` owned by the main process (`electron/src/main/localControl.ts`, `localControlHost.ts`): its token never reaches the page, and whatever crosses either way is checked there against the [local control protocol](../../extend/local-control.md). The packaged page is served from its own origin, `refract://app`, not `file://`, so activities can talk to it; `electron/src/main/appOrigin.ts` defines that origin and which pages and links are trusted. See [Desktop app](../../internals/desktop.md).

## Mobile app

The mobile app uses the SDK directly. Its native modules (LiveKit, `modules/call-service` and others) exist only in a development build, so a change to native code needs a new build, not only an over-the-air update. See [Mobile app](../../internals/mobile.md).

## CI and releases

- **GitHub Actions** (`.github/workflows/checks.yml`) runs each package's format check, type check and tests on Node 26: the quick checks for what changed on every push and PR, and every check in the merge queue before a PR lands on `develop`. `ci / checks` is the one required status. Backend tests use disposable Redis processes and MinIO; the backend and browser regression jobs each run three shards of two workers.
- **The SDK is built once** (`sdk-build`), and every job that needs it installs that build (`.github/actions/setup`), so a job installs only its own package. Don't add per-job SDK builds.
- **The server image** (`Dockerfile`) builds the SDK and the frontend, and serves the frontend's `dist/` from the backend image (`scripts/server-wrapper.sh`, pm2).
- **Versions and channels are decided in one place,** `scripts/release.sh meta`, and handed to every release job by the `meta` job: `latest` for a `vX.Y.Z` release, `develop` for a prerelease. Don't compute them anywhere else. Local builds stay `1.0.0`.
- **Nothing publishes before approval:** release jobs need the builds and the `approve` job, which waits for every check and build, then for a reviewer.
- Branches go `feature → PR → merge queue → develop → PR → main → tag vX.Y.Z`. Read [Releasing](../releasing.md) before touching release jobs.
- **A new CI check** is added to that package's `ready` and to the table in [Checks & tests](../checks.md#ci-jobs-and-where-each-runs-locally).
