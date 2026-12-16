# Getting started

This sets up a development copy of Refract.Chat: the backend and web app running from source on your machine, with their supporting services in Docker.

## What you need

- **Node.js 26**, as CI uses. 22.19 is the oldest that works, and the server image runs 24.
- **Yarn Classic** (1.x). Each package has its own `package.json` and `yarn.lock`; it's not a workspace.
- **Docker** with the Compose plugin, for Redis, LiveKit, Meilisearch, MinIO and Mailpit.

## 1. Install and build

The SDK is shared by every other package, so build it first. Yarn copies it into each package rather than linking it:

```sh
yarn --cwd sdk install
yarn --cwd sdk build
yarn --cwd backend install
yarn --cwd frontend install
```

## 2. Configure the backend

```sh
cd backend
cp .env.example .env
cp livekit-server.example.yaml livekit-server.yaml
```

- Instance settings (sign-in, upload types and so on) start at their defaults; change them under Manage instance → Config.
- For calls, LiveKit runs in Docker and needs an address your browser can reach:
  - in `livekit-server.yaml`, set `rtc.node_ip` to your machine's LAN address, and the webhook URL to `http://<that address>:8779/livekit/webhook`;
  - in `.env`, set `LIVEKIT_PUBLIC_URL=ws://<that address>:7866`.

  For calls only from a browser on the same machine, `127.0.0.1` works for both.

The other development defaults in `.env.example` already match the Docker services.

## 3. Start the services and the database

From `backend/`:

```sh
docker compose up -d
yarn migrate
yarn seed
```

`docker compose up -d` starts Redis (on port 6669), LiveKit (7866), Meilisearch (7700), MinIO (9000) and Mailpit (SMTP on 1025, its inbox at http://localhost:8025). The database is SQLite, in `backend/.data/`.

`yarn seed` adds demo accounts: `admin@localhost`, `alice@localhost` and `bob@localhost`, all with the password `password`. The backend won't start without at least one account.

## 4. Run it

In two terminals:

```sh
yarn --cwd backend start    # API on http://localhost:8778, restarts on changes
yarn --cwd frontend start   # web app on http://localhost:3001
```

Open **http://localhost:3001** and sign in as one of the demo accounts. Vite proxies `/api`, including the socket, to the backend.

## Changing the SDK

After editing `sdk/`, rebuild it and copy it into the packages that use it:

```sh
./sync-sdk.sh
```

Stop the frontend's dev server first, then restart it with `yarn --cwd frontend start --force` and hard-reload the browser, so Vite drops its cached copy. If the SDK's own dependencies changed, use `./relink-sdk.sh`, which reinstalls everything. Both scripts need Bash: on Windows, use Git Bash.

## On Windows

With Docker Desktop running, `bash dev.sh start` in Git Bash starts an already set-up checkout in the background: it builds and syncs the SDK, starts the Docker services, applies migrations, clears Vite's cache and starts the backend and frontend, then waits until the API, the web app and LiveKit (on 7866) answer. It uses `NODE_ENV=development` and ports 8778, 8779 and 3001.

```bash
bash dev.sh status                # the apps' health and the Docker services
bash dev.sh logs                  # recent backend and frontend logs
bash dev.sh restart               # restart, rebuilding the SDK and flushing Vite's cache
bash dev.sh stop                  # stop the apps and this project's Docker services
bash dev.sh stop -KeepServices    # stop only the apps
```

It doesn't install, configure or seed anything, so do steps 1 to 3 first. Its logs are in `.data/dev/`, replaced on each start, and stopping keeps the database, uploads and Docker volumes. It stops only what it started.

For calls on Windows, set the webhook to `http://host.docker.internal:8779/livekit/webhook` in `livekit-server.yaml`. For browsers on the same computer, use `127.0.0.1` for `rtc.node_ip` and in `LIVEKIT_PUBLIC_URL` (`ws://127.0.0.1:7866`), which keeps working when the Wi-Fi address changes; for other devices, use an address they can reach.

## Next

- [Project structure](project-structure.md): how the packages fit together.
- [Checks & tests](checks.md): what to run before you push.
