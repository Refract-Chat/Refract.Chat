# Project structure

Refract.Chat is one repository with several packages. Each has its own `package.json` and `yarn.lock`, and its commands run inside it (`yarn --cwd <package> ...`).

| Package     | What it is                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------- |
| `sdk/`      | `@refract-chat/sdk`: the REST client, socket manager, shared types and logic both sides need |
| `backend/`  | The server: Node.js, Express, Socket.IO and Sequelize, in TypeScript run with `tsx`          |
| `frontend/` | The web app: React, Vite and Tailwind                                                        |
| `electron/` | The desktop app: a shell around the web app, with a preload bridge for native features       |
| `mobile/`   | The mobile app: Expo and React Native, using the SDK directly                                |
| `docker/`   | Compose files and example configs for deployment                                             |
| `website/`  | This site                                                                                    |

The push relay that forwards mobile notifications to FCM and APNs lives in its own repository, [Refract-Relay](https://github.com/Refract-Chat/Refract-Relay).

## The SDK is the contract

Everything the server and the apps agree on lives in `sdk/src/types/`: request and response shapes, socket events, permissions and preferences. Change a contract there first, then the backend that produces it, then the apps that use it.

- **No second copy.** Import shared types from the SDK, never redefine them. Types only the backend needs go in `backend/types/`.
- **No framework code.** The SDK runs in browsers and Node.js, so it stays free of React, Express and Sequelize. Logic both sides need, such as permission maths, mention parsing and notification rules, belongs in it rather than duplicated.
- **The apps call the API through it.** The web app uses `import { api } from "@refract-chat/sdk"`, never raw `fetch` calls.
- **Permission bits are stored in the database.** Only ever append new ones; never reorder or reuse a bit.

The SDK is ESM, so its relative imports end in `.js`. Yarn copies it into each package, so after changing it run `./sync-sdk.sh` (see [Getting started](getting-started.md#changing-the-sdk)).

## Backend

A request goes **route → middleware → controller → service → model**:

- **Routes** (`src/routes/api/`, mounted under `/api/v1` by `api-v1.ts`) compose middleware for sign-in, rate limits, membership and permissions.
- **Middleware** (`src/middleware/`) stays small: it may call services, but holds no business rules.
- **Controllers** (`src/controllers/`) are thin: they validate the request, call services, reply, and emit socket events.
- **Services** (`src/services/`) hold the database access and domain logic, with no Express in them. They return `null` for not found, and use transactions for multi-step writes.
- **Helpers** with no side effects (bitmask maths, dates, serialisation) go in `src/lib/`. Logic the apps need too belongs in the SDK instead.
- **Models, migrations and seeders** are plain JavaScript in `models/`, `migrations/` and `seeders/`. Development and tests use SQLite; production uses MariaDB.

Permissions are deny-first bitmasks, resolved and cached in Redis. Every new endpoint needs the right middleware and checks of its own: a database lookup succeeding doesn't mean the caller may see the result. Redis also holds live state: presence, read positions, voice grants and the job queues.

| Folder                        | Holds                                                                                        |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `src/routes/`                 | The REST API (`api/`), Socket.IO handlers (`socket/`), federation, activities and health     |
| `src/redis/`                  | Everything kept in Redis: presence, read state, voice grants, permission caches, rate limits |
| `src/federation/`             | Talking to other instances                                                                   |
| `src/bin/`                    | The `yarn cli` tasks (`task.ts`), background workers and the `status` process                |
| `config/`                     | Sequelize's database connections                                                             |
| `types/`                      | Types only the backend uses; shared ones are in the SDK                                      |
| `public/activities/`          | The packaged activities the server hands out                                                 |
| `scripts/`                    | The test runner, E2E and federation test setup, MariaDB checks and the image's start script  |
| `tests/`, `tests-federation/` | The backend's tests ([Checks & tests](checks.md))                                            |

## Web app

- `@/` points at `src/`. UI primitives are in `src/components/ui/`, icons come from `lucide-react`.
- Rendering lives in `components/`, reusable React behaviour in `hooks/`, plain helpers in `lib/`.
- Style with Tailwind and the theme's tokens (`bg-card`, `text-foreground`, `border-border`), not hard-coded colours. The palette is CSS variables in `src/styles/theme.css`, which people's own themes override.
- The providers in `App.tsx`, outermost first: `AuthProvider`, `SocketProvider`, `PreferencesProvider`, `NotificationSettingsProvider`, `DataBootstrap`, `ThemeProvider`, `LivekitProvider`. App-wide side effects are small `*Bridge` components inside them.
- Socket subscriptions go through the SDK's socket manager, and each effect returns its cleanup function.

## Desktop app

The web app in the desktop shell never touches Node.js. Native features are exposed only through `electron/src/preload/preload.js`, typed in `frontend/src/electron.d.ts`. The packaged app is served from its own origin, `refract://app`.

## Further reading

The [Internals](../internals/index.md) section holds the detailed design notes: the permission system, caching, the service layer, sockets, LiveKit, federation and more.
