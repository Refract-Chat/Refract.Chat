# Run with Docker

The supported way to run Refract.Chat is the Docker Compose setup in the repository's `docker/` directory. It runs the server image with MariaDB, Redis, Meilisearch and LiveKit, and keeps everything that matters in that one directory.

## Before you start

- A Linux host with Docker and the Compose plugin.
- Two DNS names pointing at it: one for the app (e.g. `chat.example.com`) and `livekit.` in front of it for calls (`livekit.chat.example.com`).
- A reverse proxy that terminates TLS for both. Traefik is the recommended setup, on an external Docker network named `traefik-net`. Using something else, such as Nginx Proxy Manager? See [Reverse proxy & TLS](reverse-proxy.md#host-ports-raw).
- Firewall openings for LiveKit's media ports, `7867/udp` and `7868/tcp` by default.

## Quick start

Run everything from the `docker/` directory.

1. **Copy the examples:**

   ```sh
   cp .env.example .env
   cp livekit-server.example.yaml livekit-server.yaml
   cp docker-compose.override.example.yaml docker-compose.override.yaml
   ```

   Not using Traefik? Copy `docker-compose.override.example.raw.yaml` instead.

2. **Fill in the secrets.** Every `FILL_ME_IN` is a different random 64-character alphanumeric value. Generate one for each:

   ```sh
   openssl rand -hex 32
   ```

   Two of them are shared with LiveKit, so they must be the same in both files:

   | `.env`                       | `livekit-server.yaml`, under `keys:` |
   | ---------------------------- | ------------------------------------ |
   | `LIVEKIT_API_SECRET`         | `refract`                            |
   | `LIVEKIT_WEBHOOK_API_SECRET` | `webhook`                            |

3. **Set the rest:**

   | File                  | Setting           | Value                                                                                                                                           |
   | --------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
   | `.env`                | `BASE_DOMAIN`     | The app's host name, e.g. `chat.example.com`. The app's address and LiveKit's are built from it. **It can't change once the instance has data** |
   | `.env`                | `TRUST_PROXY_IPS` | Your proxy's network, so rate limits and bans see real addresses ([how to find it](reverse-proxy.md#client-ip-addresses))                       |
   | `.env`                | `DOCKER_TAG`      | Which release to run ([choosing an image](#choosing-an-image))                                                                                  |
   | `livekit-server.yaml` | `rtc.node_ip`     | The server's public IP address                                                                                                                  |

   If LiveKit lives somewhere other than `livekit.<BASE_DOMAIN>`, also set `LIVEKIT_PUBLIC_URL` in `.env`. For anything else, see the [environment reference](../configure/environment.md).

   With Traefik, the override takes its host names from `BASE_DOMAIN`. Only change its entry point (`https`) and certificate resolver (`refract_chat`) if yours differ.

4. **Create the proxy network**, if your proxy doesn't already have it:

   ```sh
   docker network create traefik-net
   ```

5. **Create the data directory.** The server runs as uid 1000, and Docker would otherwise create this as root:

   ```sh
   mkdir -p data/refract
   sudo chown -R 1000:1000 data/refract
   ```

6. **Create the database, then the first admin.** The server won't start until the database is migrated and has at least one user:

   ```sh
   docker compose pull
   docker compose run --rm backend yarn migrate
   printf '%s' 'a-long-password' | docker compose run --rm -T backend yarn cli --create-admin admin@example.org
   ```

7. **Start it:**

   ```sh
   docker compose up -d
   docker compose ps
   ```

   `docker compose ps` shows each service's health. The server waits for MariaDB, Redis and search to be healthy, then for its own checks, so give it a minute.

To fill a test instance with demo people and data instead of creating an admin, run `docker compose run --rm backend yarn seed`. The seeded accounts use the password `password`, so never seed an instance people can reach.

## After it starts

1. Open `https://<BASE_DOMAIN>` and sign in as your admin.
2. Under **Manage instance → Config**, choose who can sign up with **Registration** (open, invite-only or closed). It's open by default. See [instance settings](../configure/app-config.md#sign-in-and-registration).
3. Set up [email](../configure/services.md#email), so people can verify addresses and reset passwords.
4. Use **Create server** to make your first server, then **Invite people** from its menu.
5. Test a voice channel with two people on different networks. If they join but hear nothing, check that the LiveKit secrets match and that the media ports are open ([Voice & LiveKit](../configure/livekit.md#connecting-it-to-refract)).

## What's in the directory

| Path                           | What it is                                                                  |
| ------------------------------ | --------------------------------------------------------------------------- |
| `docker-compose.yaml`          | The services. Leave it as shipped, so upgrades stay simple                  |
| `docker-compose.override.yaml` | Your changes: proxy routing, published ports, extra services                |
| `.env`                         | Secrets and settings ([environment reference](../configure/environment.md)) |
| `livekit-server.yaml`          | LiveKit's own configuration ([Voice & LiveKit](../configure/livekit.md))    |
| `data/mariadb/`                | The database                                                                |
| `data/refract/`                | The server's `/data`: uploaded media, the federation key, push relay state  |
| `data/search/`                 | The search index. Safe to delete: it's rebuilt from the database on start   |

## Choosing an image

`DOCKER_TAG` in `.env` picks which build of the server to run:

| `DOCKER_TAG`         | Follows                                                   |
| -------------------- | --------------------------------------------------------- |
| `1.9.11`             | Exactly that release. It never moves. Best for production |
| `1.9`                | The newest `1.9.x` release                                |
| `latest`             | The newest release                                        |
| `develop`            | The newest development prerelease                         |
| `1.9.12-develop.413` | Exactly that build                                        |

Pin an exact release in production, so a restart never moves you to a new version unexpectedly. **Settings** in the app shows the running version and commit.

## Upgrading

1. **Back up** (see [below](#backups)).
2. Set the new `DOCKER_TAG` in `.env`, if you pin one.
3. Pull the new image, migrate the database, then restart:

   ```sh
   docker compose pull
   docker compose run --rm backend yarn migrate
   docker compose up -d
   ```

The server checks for pending migrations every time it starts. If it finds any, it stops with _"There are pending migrations, please run these manually!"_ instead of running on an old schema, so **always run `yarn migrate` after pulling a new image**.

## Backups

A backup is the database, `data/refract/` (uploads and the instance's keys) and your configuration. Everything else is rebuilt. Run these from the `docker/` directory.

**Back up.** The instance can stay up:

```sh
docker compose exec -T mariadb sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mariadb-dump -u root --single-transaction --routines --triggers "$MYSQL_DATABASE"' \
  > database.sql

sudo tar --numeric-owner -czf "refract-$(date -u +%Y%m%d-%H%M%S).tar.gz" \
  database.sql .env livekit-server.yaml docker-compose*.yaml data/refract

rm database.sql
```

Keep the archive off the host, and private: it holds your secrets, and the federation key other instances know you by.

**Restore**, over the same instance or into an empty `docker/` directory on a new host. **This replaces everything there**:

```sh
docker compose down
sudo rm -rf data/refract data/search
sudo tar --numeric-owner -xpzf refract-YYYYMMDD-HHMMSS.tar.gz

docker compose up -d --wait mariadb
docker compose exec -T mariadb sh -c \
  'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"
   mariadb -u root -e "DROP DATABASE IF EXISTS \`$MYSQL_DATABASE\`; CREATE DATABASE \`$MYSQL_DATABASE\`"
   exec mariadb -u root "$MYSQL_DATABASE"' \
  < database.sql

docker compose run --rm backend yarn migrate
docker compose up -d
rm database.sql
```

On a new host, skip the first two lines. Restore with the release the backup came from or a newer one, never an older one.

## Users and admin commands

Run the server's admin commands in a one-off container:

```sh
# create an admin account
printf '%s' 'a-long-password' | docker compose run --rm -T backend yarn cli --create-admin admin@example.org

# give the first account (the owner) a new password, and make sure it's an admin
printf '%s' "$PASSWORD" | docker compose run --rm -T backend yarn cli --reset-owner admin@example.org

# fill a test instance with demo data (password: password)
docker compose run --rm backend yarn seed
```

Passwords are read from stdin, so they never show in the process list (`printf` is built into the shell). More commands are listed in [Administration](administration.md).

## Building the image yourself

From the `docker/` directory, `docker compose up -d --build` builds the image from your checkout instead of pulling it. A local build has no release version, so Settings shows `1.0.0`.

## Running a push relay

Mobile push notifications go through a **push relay**, which holds the Firebase and Apple credentials for the mobile app. Instances use the public relay at `https://relay.refract.chat` by default, and register with it from the admin settings (see [Email, search & push](../configure/services.md#push-notifications)). You only need your own relay if you build and distribute your own mobile app.

The relay is a separate Compose stack, independent of the server and its Redis, in its own repository, [Refract-Relay](https://github.com/Refract-Chat/Refract-Relay):

```sh
git clone https://github.com/Refract-Chat/Refract-Relay.git
cd Refract-Relay

cp .env.example .env
cp docker-compose.override.example.yaml docker-compose.override.yaml

# put the Firebase service-account JSON (and APNs .p8 key) here
mkdir -p credentials
```

Fill in `.env` (`JWT_SECRET` from `openssl rand -hex 32`, the provider settings), and your relay's host name in the override's Traefik labels. Then:

```sh
docker compose up -d

# stop it
docker compose down
```

Instances ask the relay for access from their admin settings. Review and approve those requests on the relay:

```sh
docker compose exec relay yarn list_requests

docker compose exec relay yarn approve_request REQUEST_UUID
```

`deny_request`, `list_tokens` and `revoke_token` run the same way. Keep `JWT_SECRET` and `data/redis/` across upgrades: changing either cuts off every instance using the relay.
