# Refract.Chat mobile

The Expo / React Native client for Refract.Chat. It talks to an instance through `@refract-chat/sdk`, the same REST client and socket manager the web app uses, and follows the web's Fusion interface.

## Setup

Calls, background calls and encrypted notifications use native modules that Expo Go doesn't have, so the app runs in a **development build** of its own: get one once, and again whenever native code changes. Build the SDK first (see [Getting started](../website/src/docs/develop/getting-started.md)), then `yarn install` here.

### Development builds

| Script                     | Profile             | What you get                                                                 |
| -------------------------- | ------------------- | ---------------------------------------------------------------------------- |
| `yarn build:dev`           | `develop`           | Android dev client (APK), "Refract.Chat (Dev)", loads JS from your Metro     |
| `yarn build:dev:ios`       | `develop`           | iPhone dev client, the same, installed alongside the release app             |
| `yarn build:dev:ios-sim`   | `develop-simulator` | iOS Simulator dev client: no device registration, but no camera or mic       |
| `yarn build:preview`       | `preview`           | Android release APK with its JS built in, to install and hand round          |
| `yarn build:preview:ios`   | `preview`           | iPhone release build with its JS built in, installed from the EAS build link |
| `yarn build:prod` / `:ios` | `production`        | Signed release APK on Android; store build on iOS                            |
| `yarn ship:ios`            | `production`        | iOS build submitted to App Store Connect / TestFlight                        |
| `yarn ship:android`        | `production`        | Signed production Android APK for direct installation                        |
| `yarn ship:all`            | `production`        | Queue iOS for TestFlight and build a production Android APK                  |

Dev builds use the bundle id `chat.refract.app.dev`, so they sit beside a preview or store install (`chat.refract.app`).

An iPhone can only install an internal build (dev or preview) if it was registered first, because Apple signs these for a fixed list of devices:

1. `yarn devices:ios`, then open the link it gives on each iPhone to register it.
2. Build. A device registered after a build needs a new build (or `eas build:resign`) before it can install it.
3. Open the build's page from the EAS link or QR code on the iPhone and install. A development build on iOS 16+ also needs Developer Mode turned on (Settings › Privacy & Security).

Calls can't publish a camera or microphone from the Simulator, so test voice on a device.

To build on your own machine instead:

```sh
npx expo run:android
npx expo run:ios      # macOS with Xcode
```

Rebuild the development client whenever a native dependency or `app.json` plugin changes. JavaScript-only changes reload as usual with `yarn start`.

The SDK is copied into `node_modules` rather than linked. After changing it, run `./sync-sdk.sh` from the repo root.

### Running against a local backend

1. In `backend/`: `docker compose up -d`, `yarn seed`, then `yarn start` (port 8778).
2. Start Metro with `yarn start` and open the development build. It finds Metro on the same Wi-Fi, or scan the QR code Metro prints.
3. On the instance screen, enter `http://<your machine's LAN address>:8778`. In development the app suggests your dev machine.
4. Sign in as a seeded user, for example `alice@localhost` / `password`.

On iPhone, allow local network access when asked; without it the app can't reach Metro or the backend.

Only development builds can use a plain `http` instance like this. Preview and store builds need `https`: Android release builds refuse cleartext traffic, and iOS allows it to local addresses only.

Voice needs the backend's LiveKit (from the same compose file) to be reachable from the phone at the URL the backend hands out (`LIVEKIT_PUBLIC_URL`). Preview and store builds on Android need that URL to be `wss://`, for the same cleartext reason; given a `ws://` one they say so instead of trying, and a voice server they can't reach fails the join after 30 seconds, naming its host. It also needs LiveKit server 1.11 or later. `livekit-client` opens a data-track channel that older servers close, which logs a harmless `publisher data channel 'DATA_TRACK_LOSSY' closed unexpectedly`.

## Checks

```sh
yarn check:ts       # types
yarn test:attachments # camera permissions, capture and attachment upload regressions
yarn test:notifications # opening encrypted pushes, buttons, account/instance isolation, iOS extension constants
yarn check:bundle   # Android bundle export, as CI runs it
yarn ready          # format, types, tests and the bundle
```

`yarn test` runs every unit test.

## Things to know

- On Windows, `app.config.js` puts the real Node executable before Yarn Classic's temporary `node.cmd` launcher, which breaks the fingerprint loader's IPC channel. This applies to direct EAS commands as well as Yarn scripts. The pre-upload check rejects fingerprints missing the Expo config, plugins or referenced assets. It uses local environment variables plus the selected `eas.json` profile; it does not fetch EAS environment variables or prove that cloud-only files match. EAS still checks the final runtime. Keep these changes on each branch you build from.
- Keep `app.config.js` in CommonJS syntax (`module.exports`). Mixing its Windows-only `require()` with `export default` triggers Expo's Babel fallback on Windows, adding compiler dependencies to the fingerprint that EAS does not load. The pre-upload check rejects ES module syntax in this file before calculating a fingerprint.
- A change to a native dependency or config plugin, `modules/`, `app.json`, `app.config.js`, `eas.json`, the icons or the `package.json` scripts makes a new runtime version: installed builds no longer take updates until rebuilt. See [Mobile releases](../website/src/docs/develop/mobile-releases.md#over-the-air-updates).

## Layout

```
App.tsx                  the providers, around the navigation
index.ts                 registers LiveKit's WebRTC globals, then the app
modules/                 local native modules (see Mobile app, below)
src/theme.ts             Fusion palette, type, radii and alpha() for translucent tints
src/contexts/            session, socket, data (servers, channels, unread), live presence, the call
src/hooks/               a conversation's messages, mention labels
src/navigation/          the screens' routes
src/screens/             one file per screen
src/components/          shared UI: Text (Inter weights, the theme's colour), Icon (lucide), Avatar, Sheet, Dock, CallBar, ...
src/lib/                 formatting, media, attachments, storage, voice authorization
src/generated/           thirdPartyNotices.json, the licences About → Third-party licences lists
```

## Third-party licences

The app ships the licence of every third-party package it bundles, under About → Third-party licences. The list is generated from the installed production dependencies and committed, so rerun this after adding, removing or upgrading a dependency:

```sh
node ../scripts/third-party-notices.mjs . src/generated/thirdPartyNotices.json
```

It isn't a `package.json` script on purpose: scripts are part of the runtime fingerprint, so adding one would force a new native build.

## Docs

- [Mobile app](../website/src/docs/internals/mobile.md): what it does and how, and its native modules
- [Mobile releases](../website/src/docs/develop/mobile-releases.md): EAS builds, credentials, CI and over-the-air updates
- [Mobile push notifications](../website/src/docs/internals/mobile-push.md)
