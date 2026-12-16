# Refract.Chat SDK

The TypeScript client for the [Refract.Chat](https://refract.chat) API: every REST endpoint, the real-time socket, and the types and logic the Refract apps share. It runs in browsers and Node.js, and the Refract apps use it themselves.

## Install

```sh
npm install @refract-chat/sdk
```

`latest` is the current stable release; `develop` is the prerelease built from the development branch (`npm install @refract-chat/sdk@develop`). The SDK is versioned with the Refract.Chat platform, and the API isn't stable yet, so pin the version your instance runs.

## Usage

```ts
import { ApiService } from "@refract-chat/sdk";

const api = new ApiService();
api.setBaseURL("https://chat.example.com/api/v1");

const { token } = await api.auth.login("alice@example.com", "password");
api.setToken(token!);

const { servers } = await api.server.getUserServers();
const { channels } = await api.server.getServerChannels(servers[0].id);
```

The default export, `api`, is a ready-made instance with the relative base URL `/api/v1`, as the web app uses it.

- **Endpoints** are grouped by area: `api.auth`, `api.server`, `api.channel`, `api.message`, `api.user`, `api.friends`, `api.media`, `api.role`, `api.live`, `api.bots`, `api.calendar` and more.
- **`SocketManager`** keeps the real-time connection, and re-attaches your listeners when it reconnects. Event names are `SocketEventType`.
- **Types**: every request, response and event shape is exported (`import type { IServer, IMessage } from "@refract-chat/sdk"`).
- **Enumerations** come in up to four forms: an object for dot access (`UserActiveStatus.ONLINE`), a union type (`IUserStatus`), an array of every value (`USER_STATUSES`) and display labels (`UserActiveStatusLabels`).
- **Permissions** are bitmasks, with helpers to build and test them:

  ```ts
  import { combineServerPermissions, hasServerPermission, mergeAllowDenyPermissions } from "@refract-chat/sdk";

  const perms = combineServerPermissions("create_channels", "manage_members");
  hasServerPermission(perms, "create_channels"); // true
  const effective = mergeAllowDenyPermissions(allowMask, denyMask); // deny wins
  ```

### Bots

A server bot signs in with the token shown when it's created in **Server Settings → Bots**:

```ts
import { ApiService } from "@refract-chat/sdk";

const bot = new ApiService();
bot.setBaseURL("https://chat.example.com/api/v1");
bot.setToken(process.env.REFRACT_BOT_TOKEN!);

const { channels } = await bot.server.getServerChannels(42); // the bot's own server
```

What bots may do, their tokens, voice and rate limits are in [Bots](https://refract.chat/docs/extend/bots).

## Docs

- [API & SDK](https://refract.chat/docs/extend/api): signing in, the HTTP API and real-time events
- [SDK reference](https://refract.chat/docs/api/reference/): every class, method and type
- [REST endpoints](https://refract.chat/docs/extend/rest-api) and [socket events](https://refract.chat/docs/extend/socket-events)
- [Bots](https://refract.chat/docs/extend/bots) and [activities](https://refract.chat/docs/extend/activities)

## Developing it

This package lives in the Refract.Chat repository as `sdk/`, the shared contract between the backend and the apps.

| Command                          | What it does                                                             |
| -------------------------------- | ------------------------------------------------------------------------ |
| `yarn build`, `yarn build:watch` | Compiles `src/` to `dist/`                                               |
| `yarn test`                      | The Mocha tests                                                          |
| `yarn check:ts`                  | Type checks                                                              |
| `yarn check:package`             | Checks the package would publish only `dist/` and `src/`, and no secrets |
| `yarn ready`                     | Format, type check, test, build and check the package                    |

- It's ESM, so relative imports end in `.js`. It must stay free of React, Express and Sequelize, to run in browsers and Node.js alike.
- The apps install a copy of it, not a link: after changing it, run `./sync-sdk.sh` from the repository root.
- Leave `version` at `1.0.0`. CI publishes it at the release's version.
- Permission bits are stored in databases: only ever append one, never reorder or reuse a bit.

## License

MIT, see the `LICENSE` file. The SDK is MIT so that bots, clients and integrations built on it can use any licence; the Refract.Chat platform itself is AGPL-3.0-or-later.
