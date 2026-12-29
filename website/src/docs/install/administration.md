# Administration

Most of running an instance happens in the app, under **Manage instance**, for accounts with the instance `ADMIN` role (and, for some of it, `MOD`). A few jobs are command-line tasks.

## In the app

- **Users** and **Approval**: manage accounts. With `auth.adminApprovalRequired` in the [instance settings](../configure/app-config.md#sign-in-and-registration), every new account waits under Approval.
- **Emoji** and **Badges**: the instance's custom emoji packs and profile badges.
- **Activities**: install packaged activities and add ones hosted elsewhere (see [Activities](../extend/activities.md)).
- **IP Bans**: block an address or a CIDR range, checked on every request and socket connection. Each account's addresses are recorded, so an admin can ban them from its page.
- **Config**: instance details and features (including the file size limit), rate limits, streaming limits and the [mobile push relay](../configure/services.md#push-notifications).
- **Stats for nerds**: charts of activity, connections, latency, CPU and memory over time, plus the instance's current inventory.

Moderators see the Users list and change roles below admin. A person's servers, addresses and last-seen time are for admins only. Someone from another instance can only be allowed or denied there, since their home instance manages them. `ADMIN` is given one account at a time, after typing its username.

### Stats for nerds

The collector samples each server process every minute and keeps history for a configurable 1 to 365 days. It stores aggregate counts only: no IP addresses, message contents, URLs or user IDs. **Collection settings** turns each category on or off for the whole instance; turning one off stops new samples but keeps its history. **Customise dashboard** changes only your own view.

| Chart                                  | What it shows                                                                                             |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Activity                               | New messages, registrations, uploads and reactions                                                        |
| Connections                            | Connected sockets and online accounts, summed across server processes each minute, and connects and drops |
| Ping                                   | The Socket.IO heartbeat's round trip, measured by the server. Not call latency                            |
| Requests                               | Every HTTP request, the failed ones and the mean response time, including static files and health checks  |
| CPU, Memory                            | The server processes' use, and the host's                                                                 |
| Server information                     | Each process's runtime, architecture, CPU count, uptime and event-loop delay                              |
| Regions                                | Connections by broad time-zone region, as clients report it. Not locations                                |
| Profile shapes, channels, media, roles | How many of each there are now                                                                            |

History starts when the collector first runs, so a new instance needs a few minutes before charts appear, and missing samples show as gaps. Process CPU is relative to one core, so it can pass 100%. Host CPU and memory describe the machine the server runs on, not a container quota or a separate database or LiveKit host. Someone connected to two processes counts twice in Connections, so it isn't a count of unique people.

### Rate limits

Under **Manage instance → Config → Servers → Request limits**. Each is listed, with its default, in [instance settings](../configure/app-config.md#request-limits).

## Commands

Run these in a one-off container from the `docker/` directory, as `docker compose run --rm backend yarn cli <command>`:

| Command                                                                                | What it does                                                                                                                                                                              |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--create-admin <email>`                                                               | Creates an admin account, with the password on stdin. The first one is needed before the server will start                                                                                |
| `--import-emoji <path> [morePaths...] [--user=<id>] [--dry-run]`                       | Imports a custom emoji pack from a `.zip` or a folder of images. `5450-pepe-dab.png` becomes `:pepe-dab:`. Owned by the first admin unless `--user`                                       |
| `--prune-media [--apply]`                                                              | Finds removed or abandoned uploads, and local files no upload refers to. Only reports, until you add `--apply`                                                                            |
| `--reindex-search`                                                                     | Rebuilds the message search index from the database. Safe at any time                                                                                                                     |
| `--federation-trust <domain> approve\|reject\|accept-key\|reject-key [--discard-held]` | Decides on another instance waiting for approval, or one signing with a new key, as **Manage instance → Federation** does (see [Federation](../extend/federation.md#approving-instances)) |
| `--prune-federation`                                                                   | Removes copies of other instances' servers, conversations and people that nothing uses any more. The server also does this daily                                                          |
| `--reset-owner <email>`                                                                | Gives the first account (the owner) a new password, from stdin, and makes sure it's an admin                                                                                              |
| `--bootstrap <email>`                                                                  | Sets up a new instance without prompts: its first admin and starting settings, from JSON on stdin (`{ password, settings }`). Safe to run again                                           |

Paths given to `--import-emoji` are inside the container, so mount the pack in first, or copy it into `docker/data/refract/` and use `/data/...`.

Two more run through `yarn` directly: `docker compose run --rm backend yarn migrate` applies database migrations, which the server otherwise does as it starts (see [Upgrading](docker.md#upgrading)), and `yarn seed` fills a **test** instance with demo data.

## Sign-ins and sessions

- A sign-in made without "remember me" ends after `auth.sessionIdleDays` unused (7 by default). One made with it, and the mobile app's, lasts until it's signed out or revoked.
- Changing or resetting a password, changing an email address, or denying an account signs that account out everywhere at once: its connections are closed, and its calls are ended.
- People can see their signed-in phones and sign one out remotely, for example a lost phone. That also stops its push notifications.
- Keep server clocks in sync: sign-in tokens expire by the clock.
