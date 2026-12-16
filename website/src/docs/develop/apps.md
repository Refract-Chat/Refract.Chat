# Desktop & mobile apps

## Desktop (Electron)

The desktop app wraps the web app and adds what a browser can't: sharing an application's audio, global hotkeys and push to talk, taskbar and tray badges, notification clicks, signing in through the system browser, closing to the tray, and local control for a Stream Deck.

With the web app's dev server running (`yarn --cwd frontend start`), `yarn --cwd electron start` builds the main process and preload and opens Electron against it. The [electron README](https://github.com/Refract-Chat/Refract.Chat/blob/main/electron/README.md) has the setup, the packaging commands and the native modules.

The web app inside the shell never touches Node.js: native features are exposed only through `electron/src/preload/preload.js`, and `yarn test` checks the shell's security boundaries. Local builds are unsigned and versioned `1.0.0`.

- [Desktop app](../internals/desktop.md): how its features work
- [Desktop releases](desktop-releases.md): signing, update feeds and build channels

## Mobile (Expo)

The mobile app is Expo and React Native, using the SDK directly. Calls use LiveKit's native WebRTC module, and Android calls run through a foreground-service module of its own. Neither exists in Expo Go, so you develop in a **development build** of the app, made once and again whenever native code changes.

The [mobile README](https://github.com/Refract-Chat/Refract.Chat/blob/main/mobile/README.md) covers getting a development build, running it against your local backend, and its checks.

- [Mobile app](../internals/mobile.md): its features and native modules
- [Mobile releases](mobile-releases.md): EAS builds, credentials and over-the-air updates
