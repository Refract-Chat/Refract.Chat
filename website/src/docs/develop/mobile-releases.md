# Mobile releases

Mobile builds are made with EAS, Expo's build tooling (iOS on its build service, the Android APK on CI's own runner), and their JavaScript reaches installed apps as over-the-air updates. Every release run publishes an update alongside the server image and the desktop app ([Releasing](releasing.md)); these are the mobile app's own parts. The build commands are listed in the [mobile README](https://github.com/Refract-Chat/Refract.Chat/blob/main/mobile/README.md#development-builds). Files named here are in `mobile/` unless the path says otherwise.

## Building with EAS

Run the `ship:*` commands from `mobile/`. Each checks the local fingerprint and builds with an automatically incremented build number or Android version code. `ship:ios` submits the new iOS build to App Store Connect / TestFlight. `ship:android` produces a signed production APK, available to download and install from the EAS build page; it is equivalent to `yarn build:prod`.

`ship:all` checks both platforms before uploading either, then queues two EAS builds with `--no-wait`: iOS with automatic submission, and Android as an APK. It returns after queuing the builds and prints their EAS links; cloud builds may run together or wait for available account concurrency. Track completion and download the Android APK on those build pages. If queuing the second build fails, the first remains queued; rerun `ship:android` to retry only Android. See [Expo's automatic submission behavior](https://docs.expo.dev/build/automate-submissions/) for the iOS handoff to TestFlight.

Every `build:*` script also runs the fingerprint check before starting EAS. `yarn check:fingerprint:ios` runs just the production iOS check without uploading anything.

If an iOS build reports only a changed `node_modules/expo-video/ios` hash, check that dependency installation ran the native patch. Applying it only during prebuild leaves local builds and OTA publishers hashing the unpatched package. In an existing checkout, run `yarn postinstall` from `mobile/` before direct `eas update` commands; the build scripts already repair it through their preflight. Rebuild from the corrected checkout so future updates and the native binary share the same runtime. The generated `ios` directory may appear in the diff with `hash: null`; that entry does not contribute to the runtime hash. Keep the native package in the fingerprint so real native changes still change the runtime.

EAS prepares its upload from the Git repository root. The root [`.easignore`](https://github.com/Refract-Chat/Refract.Chat/blob/main/.easignore) includes only `mobile/` and `sdk/`, excluding generated native folders, dependency/build caches, local credentials and server runtime data. This also avoids recursively discovering nested `.gitignore` files inside container-owned Redis directories. Keep the ignore file at the repository root; a file only in `mobile/` does not control this archive.

`sdk/dist` is excluded, so `file:../sdk` would install an unbuilt SDK. The `eas-build-pre-install` script builds `../sdk` on the EAS worker before it installs this package, so every build bundles the SDK source it was uploaded with. `eas update` bundles on your machine instead, so run `./sync-sdk.sh` first, as you would for `yarn start`.

## Android credentials and Firebase configuration

Build scripts start EAS cloud builds from your terminal. Run `eas login`, then `eas credentials --platform android` to configure or inspect the production keystore. EAS manages its alias and passwords and reuses that key on subsequent builds. The production profile uses remote signing credentials. Keep the existing signing key when rebuilding an app already distributed to users.

`GOOGLE_SERVICES_JSON` is a file path, supplied by an EAS **File** environment variable, or in CI by the native jobs, which write the `GOOGLE_SERVICES_JSON` secret into `mobile/.expo/`. Locally, `app.config.js` falls back to the ignored `mobile/google-services.json`. Preview and production builds use the `production` EAS environment, matching CI updates; development builds use `development` and the `chat.refract.app.dev` package. The Firebase file must contain that profile's Android package. The relay's private Firebase Admin service-account key is separate and stays on the relay.

EAS's message that no plain text or sensitive variables were found does not report secret variables. The warning that the ignored Google services file is not uploaded is expected when EAS supplies it through its **File** variable on the build worker. Verify that `GOOGLE_SERVICES_JSON` is assigned to the production environment on the linked EAS project; the CI secret alone does not provide the file to that worker.

Keep the production Firebase file byte-for-byte identical locally, in the `GOOGLE_SERVICES_JSON` secret and in the EAS production file variable. Fingerprinting hashes its raw contents, so even a formatting or trailing-newline difference changes the runtime. For a `Runtime version mismatch`, compare the `expoConfigExternalFile` hashes in the diff and replace the differing copies with the same downloaded file. Check a file without printing its contents:

```sh
# From mobile/. In CI, GOOGLE_SERVICES_JSON already points to the file the job wrote.
sha1sum "${GOOGLE_SERVICES_JSON:-./google-services.json}"
```

EAS may place the file under a temporary `eas-environment-secrets` path. The fingerprint's `overrideHashKey: expoConfigExternalFile:contentsOnly` excludes that path from hashing. An added `android` directory with `hash: null` after prebuild is also excluded from the final hash. Neither explains a mismatch when the Firebase content hashes differ. Keep the fingerprint policy and rebuild after synchronizing the files; this preserves native compatibility checks. See [Expo file variables](https://docs.expo.dev/eas/environment-variables/manage/#secrets-and-file-variables) and [the Expo maintainer's explanation of null native-directory hashes](https://github.com/expo/expo/issues/33852).

To compile on your own machine instead, install the Android build toolchain and run `GOOGLE_SERVICES_JSON="$PWD/google-services.json" yarn build:prod --local` from `mobile/`. EAS can download its managed signing credentials, but EAS variables with secret visibility must be provided locally. See [local EAS builds](https://docs.expo.dev/build-reference/local-builds/).

## iOS

iOS builds need an Apple Developer account. EAS asks to sign in on the first build and creates the certificates and provisioning profiles itself, including the push extension's own bundle id (`<app id>.NotificationService`). For a local `expo run:ios`, set `APPLE_TEAM_ID` so both targets sign with your team.

EAS does not switch on App ID capabilities for this app. Its capability sync asks Apple for `USERNOTIFICATIONS_COMMUNICATION`, from the Communication Notifications entitlement (`com.apple.developer.usernotifications.communication`) that both targets declare. Apple's API rejects that value and the build fails. Every iOS `eas build` therefore runs with `EXPO_NO_CAPABILITY_SYNC=1`. The `mobile-ship-ios` CI job sets it. For a local build, set it yourself: `EXPO_NO_CAPABILITY_SYNC=1 yarn ship:ios` in Git Bash, or `$env:EXPO_NO_CAPABILITY_SYNC = "1"` first in PowerShell.

With sync off, turn capabilities on by hand in the Apple Developer portal (**Certificates, Identifiers & Profiles > Identifiers**):

| App ID                                 | Capabilities                                    |
| -------------------------------------- | ----------------------------------------------- |
| `chat.refract.app`                     | Push Notifications, Communication Notifications |
| `chat.refract.app.NotificationService` | Communication Notifications                     |

Develop builds use `chat.refract.app.dev` and `chat.refract.app.dev.NotificationService`, which need the same capabilities. The shared keychain group (`keychain-access-groups`) needs no portal capability. A provisioning profile made before a capability was turned on does not include it. After a change, run `eas credentials --platform ios` and remove each affected target's provisioning profile; the next build makes new ones. Without this, the build fails with "provisioning profile doesn't include the … entitlement". When a plugin adds an entitlement, add its capability to this table and to the portal.

## Native builds from CI

Every release run, develop included, builds the Android APK before the approval (`mobile-android`, [releasing](releasing.md)): `eas build --local` on the CI runner, with the keystore and version code EAS holds. A release builds the `production` profile, which increments the `versionCode`; develop builds `preview`, which keeps the current one, so each installs over the one before. The job refuses an APK that isn't `chat.refract.app` or isn't signed with the certificate in the `APK_CERT_SHA256` variable, and `github-release` attaches it as `Refract.Chat-<version>.apk`. The plugin `eas build --local` runs is pinned in `.github/actions/eas`, and runs without `EXPO_TOKEN`.

A release run, once approved, also runs `mobile-ship-ios`, which queues a production iOS build with automatic TestFlight submission; `meta` refuses a release outside `main` before anything is built. It doesn't run for develop prereleases. Between releases, **Run workflow** on the `mobile native` workflow, on `main`, queues one without submitting (`.github/workflows/mobile-native.yml`). Both use `--non-interactive --no-wait`, so a successful job means EAS accepted the build request. Follow the EAS links in the job log for the final build and TestFlight submission results. Retrying creates another build and increments its build number.

The APK, the iOS build and the over-the-air update carry the run's version: each job sets `package.json` to it with `npm version`, and `app.config.js` reads it from there. The About screen shows the version of the JavaScript running, an update's or the build's own. A build outside a release run, such as `mobile native` or a local `ship:*`, is `1.0.0`.

Configure authentication once before the first release:

1. Complete a production build for each platform locally so EAS has the Android keystore and the iOS distribution certificate and provisioning profiles, including the notification service extension. The production profile already selects remote credentials.
2. Run `eas credentials --platform ios`, select `production`, then **App Store Connect: Manage your API Key > Set up your project to use an API Key for EAS Submit**. Sign into Apple during this setup and let EAS store the key. Subsequent CI submissions use that key rather than an interactive Apple login. The production submission profile already contains this app's numeric App Store Connect ID, `6823879190`.
3. Set `EXPO_TOKEN`, a secret of the `release` environment, to an Expo access token authorized for this project; the OTA publisher uses the same secret.
4. Set `GOOGLE_SERVICES_JSON`, a secret of the `release` environment, to the Firebase file's JSON text, for the jobs' fingerprint checks. Keep it byte-for-byte identical to the EAS **production File** variable of the same name, which the cloud builder uses. `mobile-android` and `mobile-ship-ios` need the secret; a file stored only in EAS isn't available to the check, and the APK build reads the secret's copy.
5. After the first `mobile-android` run, set the `APK_CERT_SHA256` variable to the signing certificate's SHA-256 that it prints.

Valid stored signing credentials allow routine builds without Apple login. If Apple revokes or expires credentials, repair them through `eas credentials` before retrying. For automated iOS signing repairs, Expo also supports `EXPO_ASC_API_KEY_PATH` (a path to the `.p8` key), `EXPO_ASC_KEY_ID`, `EXPO_ASC_ISSUER_ID`, `EXPO_APPLE_TEAM_ID` and `EXPO_APPLE_TEAM_TYPE`. Add them to the `release` environment and the iOS jobs when needed; EAS Submit's remotely assigned API key remains a separate requirement. Keep Apple passwords, tokens and private keys out of source control and job output.

An Apple `401` does not necessarily mean the stored key is invalid. EAS CLI can request tokens lasting exactly Apple's 20-minute limit, leaving no allowance for clock differences. The iOS CI job loads `scripts/eas-apple-auth.cjs` to cap tokens and their refresh cache at 15 minutes for that EAS process. This addresses the [upstream token-lifetime issue](https://github.com/expo/eas-cli/issues/4462) without changing signing credentials. Fingerprint checks still run before the build is queued. Retrying a job from an older release uses that release's original CI configuration; it cannot pick up this fix from a later commit.

See [Expo's CI build guide](https://docs.expo.dev/build/building-on-ci/) and [non-interactive iOS submission setup](https://docs.expo.dev/submit/ios/#use-other-cicd-services).

## Build numbers

Production Android builds likewise increment the `versionCode` stored on EAS. For an app already distributed, initialise the counter once with `eas build:version:set -p android --profile production` to the last released `versionCode`.

Production iOS builds automatically increment the build number stored on EAS (`cli.appVersionSource: remote`). The user-facing version is the release's ([Native builds from CI](#native-builds-from-ci)). If App Store Connect rejects an already-used build number, create a new production build before submitting again; resubmitting the same IPA keeps its old number. For an app previously uploaded outside EAS, use `eas build:version:set -p ios --profile production` to initialize the remote counter to the last uploaded build number.

## Over-the-air updates

Release builds take new JavaScript from EAS Update without a reinstall. CI publishes an update on the run's channel, the same channel the server image and desktop app get ([releasing](../develop/releasing.md)), and each build follows the channel its profile in `eas.json` names:

| Channel   | Followed by         | Published by CI's `mobile-eas-update` job                       |
| --------- | ------------------- | --------------------------------------------------------------- |
| `latest`  | `production` builds | a release `vX.Y.Z`                                              |
| `develop` | `preview` builds    | the ready `develop → main` PR, or **Run workflow** on `develop` |

CI publishes only `latest` and `develop`, matching Docker and desktop, and only once the run is approved. Feature pull requests don't publish updates.

Every update is built as production (`APP_VARIANT=production`, the `production` EAS environment), so any build made from the same native code can run any channel's. Each GitHub release's `release.json` lists the update's runtimes at `platforms.android.runtimeVersion` and `platforms.ios.runtimeVersion` ([format](../develop/releasing.md#the-release-manifest)). `platforms.android.downloads` also names the release's APK. For a build switcher, `Updates.setUpdateRequestHeadersOverride({ "expo-channel-name": id })` moves an app to another channel, then `fetchUpdateAsync()` and `reloadAsync()` load it. There's no switcher in the app yet.

A preview and a production APK share the app id `chat.refract.app`, so check Settings › Updates for which channel the installed one follows.

An update only reaches builds with the same runtime version, which is a fingerprint of the native code (`app.config.js`). JavaScript-only changes keep it. It changes with a native dependency or config plugin, `modules/`, `app.json` / `app.config.js`, `eas.json`, the icons or the `package.json` scripts. After one of those, make a new build: an update published afterwards reaches only builds made from the same native code. `npx expo-updates runtimeversion:resolve --platform android` (with `APP_VARIANT=production`) prints the current fingerprint and what went into it.

The app checks at launch and when it comes back to the foreground (at most every 15 minutes), and downloads what it finds. A downloaded update runs the next time the app starts. Settings › Updates shows what's running (its version and, while an update runs, the installed build's), checks on demand, and offers **Update now** or **On next restart**. The app also asks once when an update is ready, but never during a call.

## Checking a release build

Check interaction smoothness in release builds on both iOS and Android; unit tests and bundle exports cannot measure device frame rate:

1. Open a private chat, including during a voice call. Confirm the composer focuses after the screen transition, then scroll toward older messages and confirm the keyboard closes without reopening. Open a pin or notification targeting a message and confirm history stays visible.
2. Repeatedly show/hide the keyboard, including predictive text and multiline drafts, and pull down/dismiss the system notification panel. Check for stuttering, extra bottom gaps, or a solid bar above the composer. The keyboard's rounded corners should retain the composer background.
3. Long-press a message, drag its menu handle a short distance, then pull or flick down to dismiss. Repeat with a long scrollable profile/emoji menu; content should still scroll independently. Check outside-tap dismissal, Android Back, and opening another picker from a menu action.
