# Releasing

Refract.Chat ships these, and a release run builds and publishes all of them with one version and channel (`scripts/release.sh meta`):

- **Server image** (Docker): the backend with the web app built in, `ghcr.io/refract-chat/refract.chat`.
- **Desktop app** (Electron): installers and update feeds, attached to the GitHub release.
- **Android app**: a signed APK, attached to the GitHub release.
- **Mobile JavaScript** (Expo EAS Update): an over-the-air update that installed mobile builds download.
- **SDK** (npm): [`@refract-chat/sdk`](https://www.npmjs.com/package/@refract-chat/sdk), for bots and integrations.
- **GitHub release**: the desktop and Android files, and `release.json`, the release's manifest.

There are two channels: `develop` for prereleases and `latest` for `vX.Y.Z` releases of `main`. Releases also queue a production iOS build on EAS, for TestFlight.

Installed desktop apps, the Linux installer and the website's downloads (desktop and Android) read the GitHub releases. What they call the latest is GitHub's latest release, which is never a prerelease; only desktop Build Selection reaches the `develop` prereleases.

## Branch flow

```mermaid
flowchart LR
  F[feature branch] -- pull request --> Q[merge queue]
  Q --> D[develop]
  D -- pull request --> M[main]
  M -- Run workflow or tag vX.Y.Z --> T[release]
  D -- every merge --> DC[channel: develop]
  T --> TC[channel: latest, Stable]
```

- Work happens on feature branches. A pull request into `develop` lands through the merge queue, which runs every check first ([Checks & tests](checks.md#ci-jobs-and-where-each-runs-locally)).
- `develop` collects them, and every merge into it publishes a develop prerelease. It goes into `main` when it's ready to release.
- A release is a `vX.Y.Z` version of `main`: **Run workflow** on `main` with the version, or a tag pushed there.

## What each run does

The workflow is `.github/workflows/ci.yml`: the checks (`checks.yml`), then, for a release run, the builds and publishing. A `vX.Y.Z` release also waits for one approval before it publishes.

| Run                                         | Checks                                   | Build and publish                         | Channel                        |
| ------------------------------------------- | ---------------------------------------- | ----------------------------------------- | ------------------------------ |
| a PR into `develop`, or a draft into `main` | quick checks for what changed            | none                                      |                                |
| the merge queue into `develop`              | all                                      | none                                      |                                |
| a merge to `develop`                        | all                                      | yes                                       | `develop`, a GitHub prerelease |
| **Run workflow** on `develop`               | all                                      | yes                                       | `develop`, a GitHub prerelease |
| a ready PR into `main`                      | all                                      | none: release it after the merge          |                                |
| the `develop → main` PR                     | none: `develop`'s run checks its commits | none                                      |                                |
| a merge to `main`                           | none                                     | none                                      |                                |
| **Run workflow** on `main`, with a version  | all                                      | yes, after an approval, and the iOS build | `latest`, the GitHub release   |
| a tag `vX.Y.Z` on `main`                    | all                                      | yes, after an approval, and the iOS build | `latest`, the GitHub release   |

**Run workflow** (Actions → ci → Run workflow) on `develop`, with no version, publishes `develop` again, for instance after a failed run; on `main`, it releases the version given. A newer push to a PR cancels its older run. A run that may release is never cancelled while it publishes: a merge to `develop` cancels only the checks and builds of an older develop run, and a develop run that finds `develop` has moved on by the time it publishes publishes nothing.

A release run goes in this order:

| Step    | Jobs                                                                                                                     | Makes                                                                                                    |
| ------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| checks  | `ci / meta`, `ci / sdk-build`, every check                                                                               | the version and channel; `sdk/dist`                                                                      |
| build   | `docker-build`, `electron-linux`, `electron-windows`, `mobile-android`                                                   | the image at its version, the signed installers and APK                                                  |
| approve | `approve` (the `release-approval` environment), a `vX.Y.Z` release only, which fails unless a reviewer approved the run  | nothing: the run waits for a reviewer                                                                    |
| publish | `current`, then `docker-publish`, `website-publish`, `sdk-publish`, `mobile-eas-update`; releases also `mobile-ship-ios` | the channels pointed at the builds; the SDK; the website image; the mobile update; the iOS build queued  |
| release | `github-release`                                                                                                         | the GitHub release, published once every file is on it; for develop, the release PR's comment linking it |

**Builds never change once made; releasing points channels at them.**

- The build step makes only things named by their version: the image `:1.9.11` or `:1.9.12-develop.1413`, and installers with the version in their names.
- Nothing is published before every check and build has passed, nor a release before its approval. Rejecting it publishes nothing.
- The GitHub release is a draft until every file is on it, so nobody sees a release half made.
- A failure while publishing can still leave other targets published: see [Failure and recovery](#failure-and-recovery).

## Versions

| Run                   | Version               |
| --------------------- | --------------------- |
| a release `v1.9.11`   | `1.9.11`              |
| a develop release run | `1.9.12-develop.1413` |
| local, or outside CI  | `1.0.0`               |

**How a develop build is versioned:** the patch after the highest release tag, its channel, and the build number (the run's number plus the `BUILD_NUMBER_OFFSET` variable).

**Why the build number is there.** It keeps builds apart and in order. electron-updater only installs a newer version on its channel, so two develop builds both called `1.9.12-develop` would never update to each other. `1.9.12-develop.1413` sorts below `1.9.12`, so the next release overtakes every develop build before it. The offset keeps the numbers above those GitLab gave earlier builds.

**Where the version shows up:** the Version line in Settings (web and desktop) and in the mobile app's About screen, the APK's and iOS build's version, the image tag and its `org.opencontainers.image.version` label, the installer names, the SDK's npm version, the EAS update's message, and the GitHub release and its `release.json`. The commit is shown beside it in Settings, as `commit` in `release.json`, and in the image's `org.opencontainers.image.revision` label.

**Where the version is decided.** `scripts/release.sh meta` (the `ci / meta` job) is the only place that decides versions and channels. Every later job reads its output:

| Variable                                                      | Example                              |
| ------------------------------------------------------------- | ------------------------------------ |
| `RELEASE_KIND`                                                | `stable`, `develop`                  |
| `RELEASE_VERSION`                                             | `1.9.12-develop.1413`                |
| `RELEASE_CHANNEL`                                             | `develop`                            |
| `RELEASE_CHANNEL_NAME`                                        | `develop`, or `Stable` for a release |
| `RELEASE_TAG`                                                 | `v1.9.12-develop.1413`, or `v1.9.11` |
| `RELEASE_COMMIT`                                              | the commit it builds                 |
| `RELEASE_PREVIOUS`                                            | for a release, the release before it |
| `DOCKER_TAGS`                                                 | `develop`, or `1.9,latest`           |
| `REFRACT_VERSION`, `REFRACT_GIT_BRANCH`, `REFRACT_GIT_COMMIT` | what the web app shows as this build |

Nothing outside CI runs it, so a local `yarn build:*` or `docker build` stays `1.0.0`. `electron/package.json`, `sdk/package.json`, `mobile/package.json`, `frontend/vite.config.js` and the Dockerfile all fall back to that.

## Channels

| Channel   | Listed as | Released by                               | Server image              | Desktop feed  | Mobile (EAS) channel | SDK (npm dist-tag) | GitHub       |
| --------- | --------- | ----------------------------------------- | ------------------------- | ------------- | -------------------- | ------------------ | ------------ |
| `latest`  | Stable    | a `vX.Y.Z` release of `main`              | `latest`, `1.9`, `1.9.11` | `latest.yml`  | `latest`             | `latest`           | the release  |
| `develop` | develop   | a merge to `develop`, or **Run workflow** | `develop`                 | `develop.yml` | `develop`            | `develop`          | a prerelease |

Every server image also keeps its exact version as a tag (`1.9.12-develop.1413`), for pinning one build. The website image (`ghcr.io/refract-chat/refract.website`, deployed from `website/docker-compose.yaml`) is built by `website-publish` with the other publishing jobs: a release gets the server image's tags (`latest`, `1.9`, `1.9.11`), and develop only `develop`.

Develop prereleases are tagged `v1.9.12-develop.1413` by `github-release`, which also tags a release from **Run workflow**; only the newest 10 prereleases are kept, and older ones are deleted with their tags. Release tags stay.

### The release manifest

Each GitHub release carries **`release.json`**, its own description: the channel's `id`, `name`, `version`, `publishedAt` and `commit`, and each client's details. Its downloads are the release's own files. For example:

```json
{
  "id": "latest",
  "name": "Stable",
  "version": "1.9.11",
  "publishedAt": "2026-10-19T04:00:00Z",
  "commit": "abc12345",
  "platforms": {
    "windows": {
      "updateMethod": "electron-updater",
      "feedUrl": "https://github.com/Refract-Chat/Refract.Chat/releases/download/v1.9.11/latest.yml",
      "downloads": [
        {
          "kind": "installer",
          "url": "https://github.com/Refract-Chat/Refract.Chat/releases/download/v1.9.11/Refract.Chat-Setup-1.9.11.exe"
        },
        {
          "kind": "portable",
          "url": "https://github.com/Refract-Chat/Refract.Chat/releases/download/v1.9.11/Refract.Chat-Portable-1.9.11.exe"
        }
      ]
    },
    "linux": {
      "updateMethod": "electron-updater",
      "feedUrl": "https://github.com/Refract-Chat/Refract.Chat/releases/download/v1.9.11/latest-linux.yml",
      "downloads": [
        {
          "kind": "appimage",
          "url": "https://github.com/Refract-Chat/Refract.Chat/releases/download/v1.9.11/Refract.Chat-1.9.11.AppImage",
          "signatureUrl": "https://github.com/Refract-Chat/Refract.Chat/releases/download/v1.9.11/Refract.Chat-1.9.11.AppImage.p7s"
        }
      ]
    },
    "android": {
      "updateMethod": "expo",
      "runtimeVersion": "android-native-fingerprint",
      "downloads": [
        {
          "kind": "apk",
          "url": "https://github.com/Refract-Chat/Refract.Chat/releases/download/v1.9.11/Refract.Chat-1.9.11.apk"
        }
      ]
    },
    "ios": { "updateMethod": "expo", "runtimeVersion": "ios-native-fingerprint" }
  }
}
```

`develop` has the same fields, with its prerelease feeds (`develop.yml`, `develop-linux.yml`) and no portable download. A mobile entry's runtime version is its over-the-air update's; Android also names the release's APK. macOS isn't built. `scripts/release.sh manifest` refuses to write one that names a file the release doesn't have, or that lacks either mobile platform.

### Server

Set `DOCKER_TAG` in `docker/.env` ([Run with Docker](../install/docker.md#choosing-an-image)):

| `DOCKER_TAG`          | Follows                                                    |
| --------------------- | ---------------------------------------------------------- |
| `1.9.11`              | exactly that release; it never moves. Best for production. |
| `1.9`                 | the newest `1.9.x` release                                 |
| `latest`              | the newest release                                         |
| `develop`             | the newest published develop prerelease                    |
| `1.9.12-develop.1413` | exactly that build                                         |

**Tags only move forward.**

- `latest` and `1.9` never go backwards, because `meta` refuses a version older than the newest release.
- A develop run checks, once its builds are done, that `develop` is still at its commit (`release.sh current`). If it has moved on, the run publishes nothing and leaves the channel to the newer run.

### Desktop

- The GitHub release has the installers, the AppImage's `.p7s` signature and the update feeds (`latest*.yml` or `develop*.yml`). Signing is in [Desktop releases](desktop-releases.md).
- `electron/scripts/release.sh assets` collects them, after checking that both feeds name the run's version and every AppImage is signed.

### Mobile

EAS builds, credentials, native builds and over-the-air updates are in [Mobile releases](mobile-releases.md); this is how they fit the run.

- **Channels.** Each build follows the channel its profile names in `mobile/eas.json`: `production` follows `latest`, and `preview` follows `develop`. Every release run publishes an over-the-air update on its channel (`mobile-eas-update`).
- **Android.** Every release run builds the APK on its own runner (`mobile-android`, `eas build --local`), before anything is published, and attaches it to the GitHub release as `Refract.Chat-<version>.apk`: the `production` profile for a release, `preview` for develop.
- **iOS.** A release queues a production build on EAS, submitted to TestFlight (`mobile-ship-ios`). Between releases, **Run workflow** on the `mobile native` workflow, on `main`, queues one without submitting. The jobs pass once EAS accepts the request; the EAS links in their logs show the result.
- **Runtime versions.** An update reaches only builds with the same runtime version, a fingerprint of the native code. `release.json` lists each platform's, so a channel switcher can offer only those a build can run.

### SDK

`sdk-publish` publishes `@refract-chat/sdk` to npm at this run's version, on the dist-tag named after its channel: `npm install @refract-chat/sdk` for the newest release, `@refract-chat/sdk@develop` for the newest prerelease, or an exact version to pin one build.

**How it publishes.** Through npm's trusted publishing: npm trusts `ci.yml` in this repository, running in the `release` environment, by its OIDC token, so there is no npm token, and npm records the build's provenance. It ships the `sdk-build` artifact every check ran against, with `npm publish --ignore-scripts` (the package's `prepublishOnly` rebuild only guards a publish by hand). The package holds only `dist/`, `src/` (which the source maps point at), `package.json`, `README.md` and `LICENSE`. `sdk/scripts/check-package.mjs` (`yarn --cwd sdk check:package`) refuses anything else, and any name like `.env`, `.npmrc`, a key or a secret; `sdk-build` runs it in every run and `sdk-publish` again before publishing.

**npm never takes a version twice.** A retried `sdk-publish` whose version is already out succeeds without publishing. A broken version can be deprecated (`npm deprecate`), not replaced: fix it and release again.

The other packages are `private` and never published.

### Going back to stable

Develop versions sort above the last release (`1.9.12-develop.1413` is newer than `1.9.11`), so moving an install from develop back to stable means installing an older version. The desktop app allows that only until it has run a build of the chosen channel. A phone doesn't compare versions: it runs its channel's newest update.

## Cutting a release

1. Once `develop`'s latest run has passed every check, mark the `develop → main` PR ready and merge it into `main`; the merge runs nothing.
2. **Actions → ci → Run workflow**, choose `main`, and enter a version newer than every release so far, like `v1.9.11`. Pushing that tag to main's commit does the same (`git tag v1.9.11 origin/main && git push origin v1.9.11`). Don't make the release on the Releases page: publishing one there creates the tag and a public release at once, before anything is built, and `github-release` then fails because the release exists.
3. The run checks everything and builds the image, both desktop installers and the APK. Approve it, and it publishes them together:
   - the image (`1.9.11`, `1.9`, `latest`)
   - the mobile update (`latest`)
   - the SDK on npm (`latest`)
   - a new iOS build queued on EAS, for TestFlight
4. Last, `github-release` makes the release: the installers, `release.json`, and notes listing every PR since the release before. For **Run workflow**, publishing it creates the tag.

`meta` stops the run before anything is built when the version:

- isn't exactly `vX.Y.Z` (or `X.Y.Z`). There are no `-rc` releases: develop builds are the prereleases.
- isn't on `main`.
- is older than the newest release, or is already tagged (`v1.9.11` and `1.9.11` are the same).

A refused **Run workflow** leaves nothing behind: run it again. Delete a refused tag, then tag again.

## Testing a feature branch

Every push runs the quick checks for what it changed; open a pull request into `develop`, and the merge queue runs everything before it lands. Run the integration and browser suites locally when a change needs them.

Once it lands, its merge publishes a develop prerelease: set `DOCKER_TAG=develop`, choose **develop** in desktop Build Selection, or install the prerelease's APK. The open release PR has one comment, kept up to date, with the newest prerelease's downloads.

## Failure and recovery

| What happened                                                                | What to do                                                                                                                                                                                     |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A check or build failed                                                      | Nothing was published, and nothing asks for approval. Fix it and push, or re-run the failed jobs.                                                                                              |
| The approval was rejected, or never given                                    | Nothing was published. Re-run the run to ask again.                                                                                                                                            |
| `approve` says nobody approved the run                                       | `release-approval` has no required reviewers, so GitHub let the job through unasked; nothing was published. Add them ([Setup](#setup)), then re-run it.                                        |
| One publishing job failed after the others succeeded                         | Re-run the failed jobs. They reuse the same builds; a native mobile retry makes a new build with a new build number. Other targets may already be published.                                   |
| A native mobile job passed but its EAS build or TestFlight submission failed | Inspect the EAS link in the job log: CI only waits for queueing. Fix the build, signing or submission problem before retrying; a retry makes a new build.                                      |
| `mobile-ship-ios` fails                                                      | It's allowed to fail, so the release goes ahead; re-run it once fixed. Set the `SKIP_IOS_SHIP` variable to `true` to leave it out.                                                             |
| `current` says develop has moved on                                          | Nothing to do: the newer commit's run publishes the channel.                                                                                                                                   |
| `sdk-build` or `sdk-publish` refuses to publish a file                       | `check:package` found something outside the published paths, or a name that looks like a secret. Remove it from `sdk/dist` or `sdk/src` (or fix `files` in `sdk/package.json`), then push.     |
| `sdk-publish` fails with `ENEEDAUTH`, or a 401, 403 or 404 from npm          | npm has no trusted publisher for this workflow, or it doesn't match: check it names this repository, `ci.yml` and the `release` environment, and allows `npm publish`. See [Setup](#setup).    |
| "EXPO_TOKEN is not set", or the desktop build is refused as unsigned         | The secret is missing from its environment (`release` or `signing`). See [Setup](#setup).                                                                                                      |
| "No feed was built"                                                          | Re-run both desktop build jobs, then `github-release`.                                                                                                                                         |
| `mobile-android` refuses the APK                                             | It's another app, or not signed with the key in `APK_CERT_SHA256`, so installed copies couldn't update to it. Check the keystore in `eas credentials --platform android`.                      |
| `github-release` failed                                                      | Re-run it. If a draft or release is already on the tag, one made by hand included, delete it first: keep a `vX.Y.Z` tag (`gh release delete v1.9.11 --yes`), but delete a develop tag it made. |
| An app didn't get an update                                                  | **Mobile:** the build's runtime version differs, because the native code changed since it was built, so make a new build.                                                                      |
| A version or tag was refused                                                 | See [Cutting a release](#cutting-a-release).                                                                                                                                                   |

## Setup

GitHub settings:

- **Rulesets.** `develop`: require a pull request, the `ci / checks` status and the merge queue. `main`: require a pull request and `ci / checks`. Tags `v[0-9]*` can only be created by maintainers and GitHub Actions, which tags develop prereleases and releases from **Run workflow**.
- **Environments:**
  - `release-approval`: required reviewers, the people who may release. No secrets. GitHub creates a missing environment without reviewers, so `approve` also checks that someone approved the run.
  - `signing`: `CS_ENC_KEY`, `CS_KEY_PWD`, for the desktop builds.
  - `release`: `EXPO_TOKEN`, and `GOOGLE_SERVICES_JSON` (the file's JSON text), for the mobile jobs. npm trusts only this environment to publish the SDK.
- **Variables:** `BUILD_NUMBER_OFFSET`, above the last GitLab pipeline number (develop versions must keep growing); `SKIP_IOS_SHIP`, `true` to leave out iOS builds; `APK_CERT_SHA256`, the APK signing certificate's SHA-256, which `mobile-android` prints until it is set.
- **npm:** a trusted publisher for `@refract-chat/sdk` on npmjs.com (the package's **Settings → Trusted publishing**): GitHub Actions, owner `Refract-Chat`, repository `Refract.Chat`, workflow `ci.yml`, environment `release`, with **Allow npm publish** ticked.
- **Packages:** make `refract.chat` and `refract.website` public after their first push.
- **Container cleanup:** the registry has no cleanup policy; old prerelease image tags stay until deleted.

Native iOS submission uses the App Store Connect API key assigned to this app in EAS, plus the public `ascAppId` in `mobile/eas.json`. Routine builds reuse EAS's remote signing credentials, so they don't need an Apple login. Complete [the one-time mobile credential setup](mobile-releases.md#native-builds-from-ci) before the next release. `GOOGLE_SERVICES_JSON` must also exist as a File variable in EAS's production environment with identical contents.

Each secret is set only on the steps that use it, never while dependencies install or build; checks never see them, and runs from forks get none. What runs beside them is pinned: the actions by commit (Dependabot proposes updates), eas-cli and the plugin `eas build --local` runs, with their whole dependency trees, by `.github/actions/eas/yarn.lock`, and the Electron builder images by digest in `ci.yml`, bumped by hand.

## Files

| File                                  | What it does                                                                                          |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `.github/workflows/ci.yml`            | the release run: builds, approval, publishing and the GitHub release                                  |
| `.github/workflows/checks.yml`        | the checks, and `meta`                                                                                |
| `.github/workflows/mobile-native.yml` | an iOS build of `main` between releases                                                               |
| `scripts/release.sh`                  | `meta` decides the version and channel; `current` the develop check; `manifest` writes `release.json` |
| `scripts/release.test.mjs`            | tests those against a real git repository, and the desktop files and manifest                         |
| `electron/scripts/release.sh`         | versions the desktop app, and collects its release files                                              |
| `electron/scripts/codesign.sh`        | signs the desktop app                                                                                 |
| `sdk/scripts/check-package.mjs`       | refuses an SDK package holding anything but what it means to publish                                  |
| `mobile/eas.json`                     | which channel each mobile build follows                                                               |
| `Dockerfile`                          | the server image                                                                                      |
