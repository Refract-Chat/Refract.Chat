# Refract.Chat server

The backend: an Express REST API and Socket.IO server over Sequelize, in TypeScript run with `tsx`. In production one image runs it as several processes (the API, a cron worker, the federation inbox and outbox, and a status endpoint), and serves the web app's build too.

## Setup

You need Node.js 26 (22.19 is the oldest that works), Yarn Classic and Docker. Build the SDK first (`yarn --cwd ../sdk install && yarn --cwd ../sdk build`); [Getting started](../website/src/docs/develop/getting-started.md) walks through the whole stack.

1. Install, and copy the example configuration:

   ```sh
   yarn install
   cp .env.example .env
   cp livekit-server.example.yaml livekit-server.yaml
   ```

   Its defaults match the Docker services below. For calls, set the LiveKit addresses as in [Getting started](../website/src/docs/develop/getting-started.md#2-configure-the-backend). Every variable is in the [environment reference](../website/src/docs/configure/environment.md).

2. Start the services: `docker compose up -d`.

   | Service         | Port                                                    |
   | --------------- | ------------------------------------------------------- |
   | Redis           | `6669`                                                  |
   | LiveKit         | `7866`, media on `7867/udp` and `7868`                  |
   | Meilisearch     | `7700`                                                  |
   | MinIO           | `9000`, console on `9001` (`minioadmin` / `minioadmin`) |
   | Mailpit         | SMTP on `1025`, inbox at http://localhost:8025          |
   | Redis for tests | `127.0.0.1:16389`                                       |

3. Create the database and fill it with demo data:

   ```sh
   yarn migrate   # creates .data/sqlite/development_sqlite.db
   yarn seed
   ```

   | Account             | Instance role | Development Team role    |
   | ------------------- | ------------- | ------------------------ |
   | `admin@localhost`   | Admin         | Owner                    |
   | `alice@localhost`   | User          | Admin                    |
   | `bob@localhost`     | User          | Member                   |
   | `dave@localhost`    | User          | Guest                    |
   | `eve@localhost`     | Moderator     | Moderator                |
   | `charlie@localhost` | User          | Guest (email unverified) |

   Every demo account's password is `password`. The two demo servers have all five standard roles, a private Staff category, read-only announcements, slow mode, a voice user limit, a group conversation and over 50,000 messages for paging. The seed is transactional, and skips a database that already has users, servers or channels: to start again, use a fresh development database.

4. `yarn start`: the API on http://localhost:8778, restarting on changes. It refuses to start until there is at least one account.

## Commands

| Command                                               | What it does                                                                                                                                                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `yarn start`                                          | The API server, with watch                                                                                                                                               |
| `yarn migrate`, `yarn seed`, `yarn drop`              | Apply migrations; add demo data; drop the database                                                                                                                       |
| `yarn sequelize-cli migration:generate --name <name>` | A new migration in `migrations/`                                                                                                                                         |
| `yarn cli --<task>`                                   | A task from `src/bin/task.ts`, such as `--create-admin <email>` with the password on stdin; see [Administration](../website/src/docs/install/administration.md#commands) |
| `yarn test`                                           | Every backend test, in two isolated workers ([Checks & tests](../website/src/docs/develop/checks.md#backend-tests))                                                      |
| `yarn test:seed`                                      | The demo seed against every migration, in its own in-memory databases                                                                                                    |
| `yarn test:federation`, `yarn instances`              | The federation suite; federated test instances to use by hand                                                                                                            |
| `yarn check:ts`                                       | Type checks                                                                                                                                                              |
| `yarn ready`, `yarn ready:full`                       | Format and type check; then also the test and federation suites                                                                                                          |
| `yarn setup:second`, `yarn start:second`              | A [second local instance](../website/src/docs/develop/second-instance.md), for federation                                                                                |

## Docs

- [Project structure](../website/src/docs/develop/project-structure.md#backend): how a request flows, and where things go
- [Environment reference](../website/src/docs/configure/environment.md) and [instance settings](../website/src/docs/configure/app-config.md)
- [REST endpoints](../website/src/docs/extend/rest-api.md) and [socket events](../website/src/docs/extend/socket-events.md)
- Internals: [service layer](../website/src/docs/internals/backend/service-layer.md), [permissions](../website/src/docs/internals/backend/permissions.md), [permission caching](../website/src/docs/internals/backend/permission-caching.md), [LiveKit](../website/src/docs/internals/backend/livekit.md), [configuration](../website/src/docs/internals/configuration.md)
