# Refract.Chat deployment templates

The Docker Compose setup for running an instance from the published server image. Copy this directory to the host that will run it, and follow [Run with Docker](../website/src/docs/install/docker.md): it covers the first start, upgrades, backups and admin commands.

| File                                       | What it is                                                                                                                                                                   |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docker-compose.yaml`                      | The services: the server, MariaDB, Redis, Meilisearch and LiveKit. Leave it as shipped                                                                                       |
| `docker-compose.override.example.yaml`     | Routing through Traefik (recommended): copy it to `docker-compose.override.yaml`                                                                                             |
| `docker-compose.override.example.raw.yaml` | Host ports for any other proxy, as the override instead                                                                                                                      |
| `.env.example`                             | The settings and secrets: copy it to `.env` ([environment reference](../website/src/docs/configure/environment.md))                                                          |
| `livekit-server.example.yaml`              | LiveKit's own configuration: copy it to `livekit-server.yaml` ([Voice & LiveKit](../website/src/docs/configure/livekit.md))                                                  |
| `NOTICE`, `licenses.extra.json`            | Licence notices shipped with the image                                                                                                                                       |
| `fixtures/`                                | The video the image build plays to check its ffmpeg (see its README)                                                                                                         |

`DOCKER_TAG` in `.env` picks the image: see [Choosing an image](../website/src/docs/install/docker.md#choosing-an-image). `docker compose up -d --build` builds it from this checkout instead, versioned `1.0.0`.
