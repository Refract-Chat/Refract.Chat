# Environment reference

The server reads these from its environment: `docker/.env` in the [Docker setup](../install/docker.md), or `backend/.env` (copied from `backend/.env.example`) when [developing](../develop/getting-started.md). They are what the server's operator decides, and changing one needs a restart. Everything an instance's admins may change is an [instance setting](app-config.md) instead, set in the app.

`docker-compose.yaml` sets a few itself (`DATABASE_URL`, `MEILI_URL`, `DATA_DIR`, `NODE_ENV`) and defaults others (`BASE_URL`, `REDIS_URL`, `LIVEKIT_API_URL`), so you don't need to. Every secret is a different random 64-character alphanumeric value, from `openssl rand -hex 32`.

## Core

| Variable               | Default                             | What it is                                                                                                                                                                                                                                                           |
| ---------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BASE_DOMAIN`          | none (required)                     | The instance's domain, e.g. `chat.example.com` (`localhost:8778` in development). Every ID it creates contains it, so **it can't change once there's data**                                                                                                          |
| `BASE_URL`             | `https://${BASE_DOMAIN}` in Compose | The address people open, e.g. `https://chat.example.com`                                                                                                                                                                                                             |
| `SERVER_PORT`          | `8778`                              | The API's port                                                                                                                                                                                                                                                       |
| `SERVER_HOST`          | all interfaces                      | The address the API and webhook listener bind to                                                                                                                                                                                                                     |
| `STATUS_PORT`          | `8781`                              | Loopback port of the image's `status` process, which answers `GET /status` with every process's state and the web server's readiness. Never publish it                                                                                                               |
| `NODE_ENV`             | `production`                        | `production` in the Docker setup; set `development` to develop. Anything else is a development instance: federation may use plain http and private addresses, activities may be on `http://localhost`, admins see the audio test panel, and there are no rate limits |
| `DATABASE_URL`         | set by Compose                      | The MariaDB connection, `mariadb://user:password@host:3306/database`, built from the `DB_*` variables. Development uses SQLite in `backend/.data/` and needs none                                                                                                    |
| `DATABASE_POOL_MAX`    | `20`                                | The most database connections each server process opens. Raise it for a very busy server, but the image runs seven processes, so keep it times seven under MariaDB's `max_connections` (151 by default)                                                              |
| `AUTO_MIGRATE`         | `true`                              | The Docker image applies pending database migrations as it starts. `false` makes it refuse to start while any are pending, so you [apply them yourself](../install/docker.md#upgrading)                                                                              |
| `LOG_LEVEL`            | `warn`                              | `error`, `warn`, `info` or `debug`                                                                                                                                                                                                                                   |
| `LOG_FORMAT`           | `json` in production, else `pretty` | `json` writes each entry as one JSON object per line, with `time`, `level`, `proc` (the process, e.g. `inbox:2`), `msg`, what it was doing and `err` with its stack. `pretty` writes the same as text                                                                |
| `DEBUG_ERROR_TRACKING` | off                                 | Set to anything to log a warning when an error can't be recorded for the admin's error tracking                                                                                                                                                                      |

The Compose file also reads `DOCKER_TAG` ([which image](../install/docker.md#choosing-an-image)) and `DB_USER`, `DB_PASSWORD`, `DB_DATABASE` and `DB_ROOT_PASSWORD` for MariaDB.

## Security

| Variable                   | Default                           | What it is                                                                                                             |
| -------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`               | none (required)                   | Signs sign-in tokens. A long random string; changing it signs everyone out                                             |
| `CORS_ORIGIN_VALUE`        | `https://${BASE_DOMAIN}`          | Comma-separated web origins allowed to call the API and Socket.IO; `refract://app` is also allowed for the desktop app |
| `TRUST_PROXY`              | `false`                           | `true` behind a reverse proxy, so client IPs come from its forwarded header                                            |
| `TRUST_PROXY_IPS`          | `127.0.0.1,::1`                   | The proxies to trust: addresses or CIDR ranges, comma-separated                                                        |
| `TRUST_PROXY_HEADER`       | `X-Forwarded-For`                 | The header to read the client IP from first                                                                            |
| `SECURITY_HEADERS_ENABLED` | `true`                            | Security headers. Always on in production                                                                              |
| `CSP_DIRECTIVES`           | built in                          | Replaces the whole Content-Security-Policy: keep frame, media and voice sources, other instances' voice servers too    |
| `REFERRER_POLICY`          | `strict-origin-when-cross-origin` | The `Referrer-Policy` header                                                                                           |
| `X_CONTENT_TYPE_OPTIONS`   | `nosniff`                         | The `X-Content-Type-Options` header                                                                                    |
| `X_DOWNLOAD_OPTIONS`       | `noopen`                          | The `X-Download-Options` header                                                                                        |

See [Reverse proxy & TLS](../install/reverse-proxy.md#client-ip-addresses) for the proxy settings.

For multiple web clients, set `CORS_ORIGIN_VALUE=https://chat.example.com,https://other.example.com`. The desktop origin is included automatically, so the default supports both the web and desktop apps. A `*` entry allows every origin in development only: in production it is replaced by `https://${BASE_DOMAIN}` with a warning, so a web client on another origin must be listed.

## Redis and search

| Variable             | Default                         | What it is                                                             |
| -------------------- | ------------------------------- | ---------------------------------------------------------------------- |
| `REDIS_URL`          | `redis://redis:6379` in Compose | Refract's Redis                                                        |
| `MEILI_URL`          | set by Compose                  | Meilisearch's address. The server won't start without it               |
| `MEILI_MASTER_KEY`   | none (required)                 | Shared by the search container and the server                          |
| `MEILI_INDEX_PREFIX` | `refract_`                      | Prefix for index names, so several instances can share one Meilisearch |

**Give Refract a Redis database of its own.** The API server clears it each time it starts and rebuilds what it holds (presence, calls, read state, permission caches, rate limits). It keeps only its own queues (`refract:*`) and federation's deliveries (`federation:*`), so anything else sharing the database is lost.

The search index only mirrors the database, so it needs no backup: see [message search](services.md#message-search).

## LiveKit

| Variable                     | Default                          | What it is                                                                      |
| ---------------------------- | -------------------------------- | ------------------------------------------------------------------------------- |
| `LIVEKIT_PUBLIC_URL`         | `wss://livekit.${BASE_DOMAIN}`   | Where people's apps connect for calls                                           |
| `LIVEKIT_API_URL`            | `http://livekit:7866` in Compose | Where the server calls LiveKit's API                                            |
| `LIVEKIT_API_KEY`            | none (required)                  | A key name from `keys:` in `livekit-server.yaml`                                |
| `LIVEKIT_API_SECRET`         | none (required)                  | That key's secret                                                               |
| `LIVEKIT_WEBHOOK_PORT`       | `8779`                           | The webhook listener. **Never publish it**                                      |
| `LIVEKIT_WEBHOOK_API_KEY`    | none (required)                  | The key LiveKit signs webhooks with: `webhook.api_key` in `livekit-server.yaml` |
| `LIVEKIT_WEBHOOK_API_SECRET` | none (required)                  | That key's secret                                                               |
| `LIVEKIT_ENABLE_ENCRYPTION`  | `true`                           | End-to-end encrypted call media. Only `false` turns it off                      |

See [Voice & LiveKit](livekit.md) for how these fit together.

## Email

| Variable                     | Default                 | What it is                                              |
| ---------------------------- | ----------------------- | ------------------------------------------------------- |
| `EMAIL_PROVIDER`             | `smtp`                  | `smtp`, or `ses` for Amazon SES                         |
| `SMTP_FROM`                  | none                    | The sender, e.g. `"Refract.Chat <noreply@example.com>"` |
| `SMTP_HOST`, `SMTP_PORT`     | none                    | The SMTP server                                         |
| `SMTP_USER`, `SMTP_PASSWORD` | none                    | SMTP credentials, if it needs them                      |
| `AWS_SES_ACCESS_KEY_ID`      | `AWS_ACCESS_KEY_ID`     | SES credentials                                         |
| `AWS_SES_SECRET_ACCESS_KEY`  | `AWS_SECRET_ACCESS_KEY` | SES credentials                                         |
| `AWS_SES_REGION`             | `us-east-1`             | The SES region                                          |

See [Email, search & push](services.md#email).

## Storage and limits

| Variable                                                          | Default                 | What it is                                                                                                    |
| ----------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `MEDIA_STORAGE`                                                   | `local`                 | `local`, or `s3` ([Media storage](../install/storage.md))                                                     |
| `DATA_DIR`                                                        | `/data` in Compose      | Holds local media and the server's keys. **Back it up with the database**                                     |
| `S3_BUCKET`, `S3_REGION`, `S3_PUBLIC_BASE_URL`                    | none                    | The bucket, its region and its address, with `MEDIA_STORAGE=s3`                                               |
| `S3_KEY_PREFIX`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`             | `uploads`, AWS, `false` | Optional S3 settings, such as MinIO's endpoint                                                                |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` | none                    | S3 credentials, when the host has no IAM role. The AWS SDK reads these itself, so the server never holds them |
| `MEDIA_MAX_FILE_SIZE_MB`                                          | `600`                   | The largest upload any setting may allow. Admins choose the limit under it                                    |
| `JSON_BODY_LIMIT_BYTES`                                           | `102400`                | The largest JSON request or socket message                                                                    |
| `SOURCE_CODE_URL`                                                 | the upstream repository | Where the apps offer this instance's source. Set it if you run a modified version (AGPL)                      |
| `FFMPEG_PATH`, `FFPROBE_PATH`                                     | `ffmpeg`, `ffprobe`     | For video profile pictures and MP4 copies of WebM attachments. The Docker image includes both                 |

Outside Docker, install an ffmpeg with the `libvpx-vp9` and `libx264` encoders and `aac` audio. Without one, instances report `profiles.videoImages: false`, accept only still images, and can't make MP4 copies of WebM attachments.

## Features

| Variable                   | Default                      | What it is                                                                                                                                               |
| -------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUSH_RELAY_URL`           | `https://relay.refract.chat` | The [push relay](services.md#push-notifications) for mobile notifications                                                                                |
| `FEDERATION_QUEUE_WORKERS` | `inline`                     | `separate` when the federation inbox and outbox run as their own processes, as in the Docker image (which sets it). Otherwise the API process works them |
