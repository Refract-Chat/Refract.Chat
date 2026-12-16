# Second local development instance

Run a persistent second backend from the same checkout, alongside the normal
development instance. No worktree or duplicate dependencies are needed. This uses
real Redis, Meilisearch, Mailpit and LiveKit, not the test harness's voice stub.
Media uses local storage, so a second MinIO is not needed.

## Setup

Run from `backend/` with the usual dependencies and SDK already installed:

```sh
yarn setup:second
docker compose -f docker-compose.second.yaml up -d
yarn migrate:second
yarn seed:second
yarn start:second
```

`setup:second` copies `.env.second.example` to `.data/second/.env`, unless it's already there. Run it before the
other commands; startup doesn't migrate or seed.

`seed:second` uses the normal demo seed: `admin@localhost`, `alice@localhost`,
`bob@localhost`, etc., all with password `password`. It skips databases that already
contain users, servers or channels. Registration is open without email verification
or admin approval. All credentials in this setup are development-only.

The backend runs in watch mode against the same source as the first instance.
Relative database, media, log and signing-key paths resolve inside `.data/second/`.
The SQLite file is `.data/second/.data/sqlite/development_sqlite.db`.
The package commands simply change into that directory and invoke the existing
tools with Node's `--env-file=.env`. There is no custom runner or alternate Sequelize
config. The primary `.env` is not loaded; exported shell variables still take
precedence, so do not export the first instance's settings into this terminal.
The commands explicitly set `NODE_ENV=development`.

In a separate terminal, from the repository root:

```sh
yarn --cwd frontend start:second
```

Open <http://localhost:3002>. If asked for a server address, use that URL.
Keep this frontend running: `localhost:3002` is the second instance's federation
identity, and Vite proxies discovery, federation and API requests to its backend.
It runs alongside the first frontend on 3001. `frontend/vite.second.config.ts` fixes
the port (failing rather than moving if 3002 is taken), points the proxy at
`localhost:8878`, and keeps a separate dependency cache (`node_modules/.vite-second`)
so the two dev servers do not break each other. If you change `SERVER_PORT` in
`.data/second/.env`, update that config to match.

| Service                        | Second instance                  |
| ------------------------------ | -------------------------------- |
| Frontend / federation identity | `localhost:3002`                 |
| Backend API                    | `http://localhost:8878`          |
| LiveKit webhook listener       | `8879`                           |
| Redis                          | `127.0.0.1:6769`                 |
| Meilisearch                    | `http://127.0.0.1:7800`          |
| Mailpit UI / SMTP              | `http://127.0.0.1:8125` / `1125` |
| LiveKit signaling / UDP / TCP  | `7966` / `7967` / `7968`         |

The standalone Compose project is named `refract-dev-second`; it has no fixed
container names and does not share the first instance's volumes or network.
Use it **by itself**, not as an override merged with `docker-compose.yaml`.
Docker service ports bind to loopback. The backend listens on all interfaces so
LiveKit can deliver webhooks through `host.docker.internal` (including on Linux via
`host-gateway`). Allow that host bridge traffic through your firewall; do not expose
this development backend to untrusted networks.

## Turn on federation

On **both** instances, under Manage instance → Config → Federation, turn on federation (`federation.enabled`). With
`NODE_ENV=development` they reach each other over plain http. If one uses an allow list (`federation.allowedInstances`), add the other.

The first instance's `BASE_DOMAIN` must already be reachable and serve `/.well-known/refract.json`
and `/federation/v1`. For a **fresh** first instance, `BASE_DOMAIN=localhost:3001`
with `BASE_URL=http://localhost:3001` works through its usual Vite frontend.
**Do not change an existing instance's domain after seeding**: GUIDs embed it. If
your old identity is only `localhost`, it needs a proxy on that address (port 80),
or use a fresh database with a reachable identity. Changing only `.env` will not
rename existing GUIDs.

From the first frontend, search for `alice@localhost:3002`, send a friend request,
and accept it on the second frontend. Test DMs in both directions and paste a full
server invite URL from the second instance into the first instance's join dialog.
From the second frontend, address users using the first instance's actual
`BASE_DOMAIN`. Never change either identity while retaining its database.

LiveKit is configured for browsers on this machine only (`127.0.0.1`). Testing from
other machines needs reachable host addresses, matching port bindings, and adjusted
LiveKit configuration. Both instances need working LiveKit for calls on channels
they own. Plain HTTP/WebSocket federation is allowed here only for development.

## Stop, restart and validate

Ctrl+C stops the second backend or frontend in its terminal. To stop only the second
instance's prerequisites, from `backend/`:

```sh
docker compose -f docker-compose.second.yaml down
```

Data and editable configs persist across restarts. Do not use this Redis for tests
that flush their database; the automated federation harness uses its own dedicated
Redis on port `16389` instead.
