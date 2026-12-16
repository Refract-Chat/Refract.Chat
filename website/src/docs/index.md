# What is Refract.Chat?

> The API can still change between releases. **[Back up](install/docker.md#backups) before every upgrade.**

Refract.Chat is a voice-first chat platform you host yourself: servers and channels, direct messages and group chats, with voice, video and screen-sharing built in. It's open source under the [GNU Affero General Public License v3.0 or later](https://choosealicense.com/licenses/agpl-3.0/), with the SDK and mobile app under the MIT licence.

## Features

- **Servers**: community spaces with text and voice channels, organised into categories.
- **Private channels**: direct messages and group chats between two or more people, with text and voice.
- **Voice, video and screen-sharing**: calls in any voice channel or conversation, built on [LiveKit](https://livekit.io/).
- **Encrypted calls**: call audio, video and screen-shares are encrypted by default, so the media server never sees them. Messages and uploaded files are not end-to-end encrypted.
- **Roles and permissions**: granular, deny-first permissions for every server and channel.
- **Sign-in options**: email and password, plus any OAuth or OpenID Connect provider.
- **Bots, activities and federation**: server bots through the API, shared web activities in calls, and friends, conversations and servers across instances.

## What an instance is made of

One instance is a handful of containers, all in the supplied Docker Compose file:

| Part                       | What it does                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Server** (`backend`)     | The Refract.Chat image: the API, real-time events over Socket.IO, background workers, and the web app itself |
| **MariaDB**                | Everything that lasts: accounts, servers, channels, messages                                                 |
| **Redis**                  | Live state: presence, read positions, voice grants, rate limits and the job queues                           |
| **Meilisearch** (`search`) | The message search index. It's rebuilt from the database, so it never needs a backup                         |
| **LiveKit**                | The media server for calls, with its own Redis. People's apps connect to it directly                         |
| **Media storage**          | Uploaded files and pictures, on the server's disk or in S3-compatible object storage                         |

People use the web app the instance serves, the [desktop app](../download.md) for Windows and Linux, or the mobile app. Each app signs in to any instance by its address.

## Where to go next

- **Run an instance**: start with [Run with Docker](install/docker.md), then put it behind a [reverse proxy](install/reverse-proxy.md).
- **Configure it**: the [environment](configure/environment.md), [instance settings](configure/app-config.md) and [voice](configure/livekit.md).
- **Build on it**: the [API and SDK](extend/api.md), [bots](extend/bots.md) and [activities](extend/activities.md).
- **Work on Refract.Chat itself**: [getting started](develop/getting-started.md).
