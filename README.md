[![CI status on develop](https://img.shields.io/github/actions/workflow/status/Refract-Chat/Refract.Chat/ci.yml?branch=develop&label=ci)](https://github.com/Refract-Chat/Refract.Chat/actions/workflows/ci.yml?query=branch%3Adevelop)
[![Latest release](https://img.shields.io/github/v/release/Refract-Chat/Refract.Chat?label=release)](https://github.com/Refract-Chat/Refract.Chat/releases/latest)
[![SDK on npm](https://img.shields.io/npm/v/@refract-chat/sdk?label=sdk)](https://www.npmjs.com/package/@refract-chat/sdk)
[![Licence](https://img.shields.io/github/license/Refract-Chat/Refract.Chat)](./LICENSE)

# Refract.Chat

Voice-first chat you host yourself: servers, channels and DMs, with voice, video and screen-sharing built in.

[Website](https://refract.chat) · [Docs](https://refract.chat/docs/) · [Download](https://refract.chat/download) · [Releases](https://github.com/Refract-Chat/Refract.Chat/releases)

![Refract.Chat: a server's text channel, with people in its voice channels](./website/src/public/screenshot.png)

> The API can still change between releases. **Back up before every upgrade.**

We provide a completely open platform, and publish our code under the [GNU Affero General Public License v3.0 or later](https://choosealicense.com/licenses/agpl-3.0/). The SDK (`sdk/`) is MIT-licensed so bots and integrations can use any licence, and so is the mobile app (`mobile/`), so it can be published on Apple's App Store.

## Features

- **Servers** - Create and manage community spaces
- **Encrypted Calls** - By default, call media (voice, video, screen) is encrypted with a per-call ephemeral key the media server never sees. Messages and uploaded files are not end-to-end encrypted.
- **Server Channels** - Organized chat channels with categories and a type of voice or text.
- **Private Channels** - Private chat channels between two or more users, supports both voice and text.
- **Voice, Video and Screen-Sharing** - Built-in voice/video calls via deep LiveKit integration
- **Roles & Permissions** - Granular permission system for servers and channels
- **Sign-in options** - email and password, plus any OAuth or OpenID Connect provider

## Documentation

The docs are published at [refract.chat/docs](https://refract.chat/docs/), and written in [`website/src/docs/`](./website/src/docs/index.md) in this repository.

- **Run an instance:** [Run with Docker](./website/src/docs/install/docker.md), then [configure](./website/src/docs/configure/environment.md) it.
- **Build on it:** the [API & SDK](./website/src/docs/extend/api.md), [bots](./website/src/docs/extend/bots.md) and [activities](./website/src/docs/extend/activities.md).
- **Work on it:** [Getting started](./website/src/docs/develop/getting-started.md), [project structure](./website/src/docs/develop/project-structure.md), [checks & tests](./website/src/docs/develop/checks.md), [releasing](./website/src/docs/develop/releasing.md) and [contributing](./website/src/docs/develop/contributing.md).
- **How it works:** [Architecture](./website/src/docs/internals/index.md) and the rest of the internals.

## Packages

This is one repository with several packages, each with its own dependencies and commands (it isn't a Yarn workspace). Each package's README has its setup and commands.

| Package                             | What it is                                                                                           |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`sdk/`](./sdk/README.md)           | `@refract-chat/sdk`: the API client, socket manager, and the types and logic shared by every package |
| [`backend/`](./backend/README.md)   | The server: Express, Socket.IO and Sequelize                                                         |
| [`frontend/`](./frontend/README.md) | The web app: React, Vite and Tailwind                                                                |
| [`electron/`](./electron/README.md) | The desktop app                                                                                      |
| [`mobile/`](./mobile/README.md)     | The mobile app: Expo and React Native                                                                |
| [`docker/`](./docker/README.md)     | The Compose setup for running an instance                                                            |
| [`website/`](./website/README.md)   | [refract.chat](https://refract.chat): the home page, the docs and the downloads                      |

To run it from source, follow [Getting started](./website/src/docs/develop/getting-started.md).

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Contributions are made under its contributor terms, agreed by signing off your pull request.

## License

Copyright (C) 2026 Refract.Chat contributors.

- The platform (backend, web app, desktop app, push relay, website) is licensed under the [GNU Affero General Public License v3.0 or later](./LICENSE). If you run a modified version for other people, you must offer them its source; set `SOURCE_CODE_URL` in the backend's environment to where it is, and the apps link to it.
- The SDK (`sdk/`) is licensed under the [MIT licence](./sdk/LICENSE).
- The mobile app (`mobile/`) is licensed under the [MIT licence](./mobile/LICENSE): Apple's App Store terms add restrictions the AGPL forbids. The server it talks to is still AGPL, so every instance's source stays open.
- Third-party components keep their own licences. The apps list them under Settings → About, and builds ship them as `licenses/*.json`; the server image includes `THIRD_PARTY_NOTICES.json` and `NOTICE`.
- The name, logo and Beam are covered by the [trademark policy](./TRADEMARK.md), not the code licences.
