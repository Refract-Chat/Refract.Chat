# Releasing

Refract.Chat ships four things, and a release pipeline builds and publishes all four:

- **Server image** (Docker): the backend with the web app built in, in this project's container registry (`ghcr.io/refract-chat/refract.chat`).
- **Desktop app** (Electron): installers and update feeds in the install bucket, `https://install.refract.chat/`.
- **Mobile JavaScript** (Expo EAS Update): an over-the-air update that installed mobile builds download.
- **SDK** (npm): [`@refract-chat/sdk`](https://www.npmjs.com/package/@refract-chat/sdk), published to the `refract-chat` npm org for bots and integrations.

Release pipelines give all four the same version and channel (`scripts/release.sh meta`). CI publishes two channels: `develop` for prereleases and `latest` for release tags on `main`. Feature merge requests run quick checks without building or publishing release assets.

Release tags on `main` also queue production native mobile builds: iOS for TestFlight and Android as a signed APK. EAS performs those builds separately; the GitLab jobs finish when EAS accepts them. Native builds do not run in `develop` pipelines.

## Branch flow

```mermaid
flowchart LR
  F[feature branch] -- merge request --> D[develop]
  D -- merge request --> M[main]
  M -- tag vX.Y.Z --> T[release]
  D -- release pipeline --> DC[channel: develop]
  T --> TC[channel: latest, Stable]
```

- Work happens on feature branches, merged into `develop` through merge requests.
- `develop` collects them, and goes into `main` when it's ready to release.
- A release is a `vX.Y.Z` tag on `main`.

## What each pipeline does

Pipelines run for merge requests, tags, pushes to `develop` without an open MR, and an explicit **New pipeline** on `develop` (`workflow:` in `.gitlab-ci.yml`). While `develop` has an open MR, its MR pipeline replaces the automatic push pipeline. Pushes to `main`, including merging the release MR, start a pipeline only if they change `mobile/`, and it only queues production native builds. A newer push cancels obsolete checks and builds.

| Pipeline                      | Checks                                    | Docker images     | Desktop installers | Mobile update | Channel                   |
| ----------------------------- | ----------------------------------------- | ----------------- | ------------------ | ------------- | ------------------------- |
| feature MR into `develop`     | affected quick checks                     | none              | none               | none          |                           |
| draft `develop → main` MR     | affected quick checks                     | none              | none               | none          |                           |
| ready `develop → main` MR     | all                                       | build and publish | build and publish  | publish       | `develop`                 |
| push to `develop`, MR open    | no duplicate pipeline                     |                   |                    |               |                           |
| push to `develop`, no MR      | all                                       | build and publish | build and publish  | publish       | `develop`                 |
| **New pipeline** on `develop` | all                                       | build and publish | build and publish  | publish       | `develop`                 |
| push or merge to `main`       | none (native builds if `mobile/` changed) |                   |                    |               |                           |
| tag `vX.Y.Z` on `main`        | all                                       | build and publish | build and publish  | publish       | `latest` + GitLab Release |

Every pipeline that publishes the images also publishes the SDK to npm (`sdk:publish`) on the same channel.

**Quick checks** are affected formatting, type checks, SDK tests, frontend unit tests, mobile unit tests and Electron checks. Backend integration, Redis integration, browser e2e, federation, regression and mobile bundle checks run only in full validation pipelines. A ready hotfix MR targeting `main` also runs every check, but publishes only after it is merged and tagged.

**While the release MR is draft**, use **Build → Pipelines → New pipeline**, select `develop`, and run it to validate and publish a prerelease on demand. The draft MR's automatic pipelines stay quick. After marking the MR ready, push a new commit or select **Run pipeline** in the MR's **Pipelines** tab to run full validation with the current draft status. Existing pipelines keep the rules selected when they were created. See [GitLab's merge request pipeline triggers](https://docs.gitlab.com/ci/pipelines/merge_request_pipelines/).

The stages run in this order:

| Stage      | Jobs                                                                                                                                     | Makes                                                                                                |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `prepare`  | `sdk:build`, `release:meta`                                                                                                              | `sdk/dist` for every later job; the version and channel, as `release.env`                            |
| `validate` | format and type checks                                                                                                                   |                                                                                                      |
| `test`     | quick tests; full pipelines also run integration, federation, e2e, regression and mobile bundle                                          |                                                                                                      |
| `build`    | `docker:build`, `electron:package:linux` / `:win`                                                                                        | the images at their version, the installers                                                          |
| `release`  | `docker:publish`, `website:docker`, `electron:publish`, `sdk:publish`, `mobile:eas-update`; tags also run `mobile:ship:ios` / `:android` | the channels pointed at those builds; the SDK on npm; the website image; native builds queued on EAS |
| `catalog`  | `release:channels`                                                                                                                       | `channels.json`, after every publisher succeeds                                                      |
| `.post`    | `release:gitlab` (tags only)                                                                                                             | the GitLab Release                                                                                   |

The one overlap: test jobs wait only for `prepare` (`needs`), so they run alongside `validate`. Every later stage still waits for both.

**Builds never change once made; releasing points channels at them.**

- The build stage makes only things that don't change once made: an image tag named after the version, and installers with the version in their file names.
- The release stage then points the channels at them.
- Release jobs keep to stage order. They take artifacts through `dependencies`, never `needs`, so they start only once every check and every build in the pipeline has passed.
- A tag's image, desktop app, SDK and mobile update therefore go out together, or not at all if anything before them failed.
- A failure inside the release stage can still leave the other targets published: see [Failure and recovery](#failure-and-recovery).

## Versions

| Pipeline                        | Version              |
| ------------------------------- | -------------------- |
| tag `v1.9.11`                   | `1.9.11`             |
| push to `develop`               | `1.9.12-develop.413` |
| ready `develop → main` MR       | `1.9.12-develop.414` |
| on-demand pipeline on `develop` | `1.9.12-develop.415` |
| local, or outside CI            | `1.0.0`              |

**How a branch build is versioned.** A branch build's version has three parts:

- the patch after the highest release tag
- its channel
- the pipeline's number (`CI_PIPELINE_IID`)

**Why the pipeline number is there.** It keeps builds apart and in order. electron-updater only installs a newer version on its channel, so two develop builds both called `1.9.12-develop` would never update to each other. `1.9.12-develop.413` sorts below `1.9.12`, so the next release overtakes every branch build before it.

**Where the version shows up:**

- the Version line in Settings (web and desktop)
- the image tag and its `org.opencontainers.image.version` label
- the installer names
- the SDK's npm version
- the EAS update's message
- the shared client catalog

The commit is shown beside the version in Settings, as `commit` in the catalog, and in the image's `org.opencontainers.image.revision` label.

**Where the version is decided.** `scripts/release.sh meta` is the only place that decides versions and channels. It hands these variables to every later job through a dotenv report (`release.env`):

| Variable                                                      | Example                              |
| ------------------------------------------------------------- | ------------------------------------ |
| `RELEASE_KIND`                                                | `stable`, `develop`                  |
| `RELEASE_VERSION`                                             | `1.9.12-develop.413`                 |
| `RELEASE_CHANNEL`                                             | `develop`                            |
| `RELEASE_CHANNEL_NAME`                                        | `develop`, or `Stable` for a tag     |
| `DOCKER_TAGS`                                                 | `develop`, or `1.9,latest`           |
| `REFRACT_VERSION`, `REFRACT_GIT_BRANCH`, `REFRACT_GIT_COMMIT` | what the web app shows as this build |

Nothing outside CI runs it, so a local `yarn build:*` or `docker build` stays `1.0.0`. `electron/package.json`, `sdk/package.json`, `frontend/vite.config.js` and the Dockerfile all fall back to that.

## Channels

| Channel   | Listed as | Released by                                                             | Server image              | Desktop feed  | Mobile (EAS) channel | SDK (npm dist-tag) |
| --------- | --------- | ----------------------------------------------------------------------- | ------------------------- | ------------- | -------------------- | ------------------ |
| `latest`  | Stable    | a release tag on `main`                                                 | `latest`, `1.9`, `1.9.11` | `latest.yml`  | `latest`             | `latest`           |
| `develop` | develop   | the ready release MR, a fallback push, or an on-demand develop pipeline | `develop`                 | `develop.yml` | `develop`            | `develop`          |

The server image uses these tags. CI doesn't create `main` or feature-branch channels.

Every server image also keeps its exact version as a tag (`1.9.12-develop.413`), for pinning one build.

The website image (`website`, deployed from `website/docker-compose.yaml`) has only the `latest` and `develop` tags. With no version tag to build first, `website:docker` builds and pushes it straight to its channel in the release stage, once every check, `website:check` included, has passed.

### Shared client catalog

**`https://install.refract.chat/channels.json`** lists every published channel, for the website's downloads and the desktop app's build switcher. Its CORS policy allows `https://refract.chat` and `https://install.refract.chat`. Each channel's `id`, `name`, `version`, `publishedAt` and `commit` are what installed desktop apps read; `platforms` adds each client's details. For example:

```json
{
  "channels": [
    {
      "id": "latest",
      "name": "Stable",
      "version": "1.9.11",
      "publishedAt": "2026-10-19T04:00:00Z",
      "commit": "abc12345",
      "platforms": {
        "windows": {
          "updateMethod": "electron-updater",
          "feedUrl": "https://install.refract.chat/latest.yml",
          "downloads": [
            {
              "kind": "installer",
              "url": "https://install.refract.chat/Refract.Chat-Setup-1.9.11.exe"
            },
            {
              "kind": "portable",
              "url": "https://install.refract.chat/Refract.Chat-Portable-1.9.11.exe"
            }
          ]
        },
        "linux": {
          "updateMethod": "electron-updater",
          "feedUrl": "https://install.refract.chat/latest-linux.yml",
          "downloads": [
            {
              "kind": "appimage",
              "url": "https://install.refract.chat/Refract.Chat-1.9.11.AppImage",
              "signatureUrl": "https://install.refract.chat/Refract.Chat-1.9.11.AppImage.p7s"
            }
          ]
        },
        "android": {
          "updateMethod": "expo",
          "runtimeVersion": "android-native-fingerprint"
        },
        "ios": {
          "updateMethod": "expo",
          "runtimeVersion": "ios-native-fingerprint"
        }
      }
    }
  ]
}
```

`develop` has the same fields, with its prerelease feeds (`develop.yml`, `develop-linux.yml`) and no portable download. Mobile entries describe over-the-air updates, not installers: the Android APK is found through a hand-edited `latest-android.txt` in the bucket instead ([website README](https://github.com/Refract-Chat/Refract.Chat/blob/main/website/README.md#downloads)). macOS isn't built.

Only `release:channels` writes the catalog, after every publisher has succeeded, one pipeline at a time (`release-channels` resource group). It replaces its own channel's entry, keeps the other, and uploads with `Cache-Control: no-cache`.

### Server

Set `DOCKER_TAG` in `docker/.env` ([Run with Docker](../install/docker.md#choosing-an-image)):

| `DOCKER_TAG`         | Follows                                                    |
| -------------------- | ---------------------------------------------------------- |
| `1.9.11`             | exactly that release; it never moves. Best for production. |
| `1.9`                | the newest `1.9.x` release                                 |
| `latest`             | the newest release                                         |
| `develop`            | the newest published develop prerelease                    |
| `1.9.12-develop.413` | exactly that build                                         |

**Tags only move forward.**

- `latest` and `1.9` never go backwards, because release-meta refuses a tag older than the newest release.
- Every develop publisher checks the source branch's current commit before publishing. When an older pipeline finishes after develop has moved on, it leaves the channel to the newer pipeline. This also applies to MR pipelines, where `CI_COMMIT_BRANCH` is unset.

### Desktop

- Installed apps poll `https://install.refract.chat/` for their channel's feed.
- The bucket's `channels.json` lists every published channel as `{ id, name, version, publishedAt, commit, platforms }`. **Settings → Desktop App → Enable Build Selection** reads the original fields and switches between them.
- The details are in [Desktop releases](desktop-releases.md#build-channels).

### Mobile

EAS builds, credentials, CI native builds and over-the-air updates are in [Mobile releases](mobile-releases.md); this is how they fit the pipeline.

- **Channels.** Each build follows the channel its profile names in `mobile/eas.json`: `production` follows `latest`, and `preview` follows `develop`. Every pipeline that publishes publishes an over-the-air update on its channel (`mobile:eas-update`).
- **Native builds.** A release tag on `main` queues production builds on EAS: iOS submitted to TestFlight, and a signed Android APK (`mobile:ship:ios`, `mobile:ship:android`). A push to `main` that changes `mobile/` queues the same builds without submitting (`mobile:build:*`). The jobs pass once EAS accepts the request; the EAS links in their logs show the result.
- **Runtime versions.** An update reaches only builds with the same runtime version, a fingerprint of the native code. `channels.json` lists each channel's runtime per platform, so a channel switcher can offer only those a build can run.

### SDK

`sdk:publish` publishes `@refract-chat/sdk` to npm at this pipeline's version, on the dist-tag named after its channel: `npm install @refract-chat/sdk` for the newest release, `@refract-chat/sdk@develop` for the newest prerelease, or an exact version to pin one build. Like the other develop publishers, it leaves the `develop` tag alone once develop has moved on.

**What it ships.** The `sdk:build` artifact every check ran against, with `npm publish --ignore-scripts` (the package's `prepublishOnly` rebuild only guards a publish by hand). The package holds only `dist/`, `src/` (which the source maps point at), `package.json`, `README.md` and `LICENSE`. `sdk/scripts/check-package.mjs` (`yarn --cwd sdk check:package`) refuses anything else, and any name like `.env`, `.npmrc`, a key or a secret; `sdk:build` runs it in every pipeline and `sdk:publish` again before publishing. The npm token is written to a throwaway user config outside the package, so npm can never pack it.

**npm never takes a version twice.** A retried `sdk:publish` whose version is already out succeeds without publishing. A broken version can be deprecated (`npm deprecate`), not replaced: fix it and release again.

**The first publish.** npm points `latest` at a package's first version whatever its tag. If the first publish is a develop prerelease, `latest` names it until the first release tag moves it (or `npm dist-tag add @refract-chat/sdk@<version> latest` by hand).

The other packages are `private` and never published.

### Going back to stable

Branch versions sort above the last release (`1.9.12-develop.413` is newer than `1.9.11`), so moving an install from develop back to stable means installing an older version. The desktop app allows that only until it has run a build of the chosen channel. A phone doesn't compare versions: it runs its channel's newest update.

## Cutting a release

1. Mark the `develop → main` MR ready, run a new MR pipeline, and wait for every check, build and prerelease publication to pass. Merge it into `main`; the merge doesn't repeat the checks or publish anything, though it queues native builds if `mobile/` changed.
2. Tag main's commit with a version newer than every release so far: `git tag v1.9.11 origin/main && git push origin v1.9.11`, or **Code → Tags** in GitLab.
3. The tag pipeline runs every check and builds the image and both installers. It then publishes them together:
   - the image (`1.9.11`, `1.9`, `latest`)
   - the desktop app (Stable)
   - the mobile update (`latest`)
   - the SDK on npm (`latest`)
   - new native mobile builds queued on EAS: iOS for TestFlight and an Android APK
4. `release:channels` publishes the shared client catalog after all publishers succeed.
5. Last, `release:gitlab` creates the GitLab Release:
   - the image to pull
   - the installer links
   - a compare link to the release before, which lists every merge since

`release:meta` stops a tag pipeline before anything else runs when the tag:

- isn't exactly `vX.Y.Z` (or `X.Y.Z`). There are no `-rc` tags: branch builds are the prereleases.
- isn't on `main`.
- is older than the newest release, or names a version that's already tagged (`v1.9.11` and `1.9.11` are the same).

Delete a refused tag, then tag again.

## Testing a feature branch

Open a merge request into `develop`. Its pipeline runs affected quick checks without Docker builds, Electron installers or publishing jobs. Run integration and browser tests locally when developing changes that need them; the release MR runs the complete suite before release.

After merging the feature, try the next published `develop` prerelease: set `DOCKER_TAG=develop`, choose **develop** in desktop Build Selection, or use a mobile preview build. If the release MR is draft, start an on-demand pipeline on `develop` to publish that build.

## Failure and recovery

| What happened                                                                                      | What to do                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A check or build failed                                                                            | Nothing was published. Fix it and push, or retry the job.                                                                                                                                                                    |
| One release job failed after the others succeeded                                                  | Retry the failed job. Image and installer publication reuses the same builds; a native mobile job retry creates a new build with an incremented build number. Other targets may already have published or queued.            |
| A native mobile job passed but its EAS build or TestFlight submission failed                       | Inspect the EAS link in the job log. CI only waits for queueing. Repair the reported build/signing/submission issue before retrying; a retry creates a new build.                                                            |
| `mobile:ship:ios` fails                                                                            | It's allowed to fail, so the catalog and GitLab Release go ahead; retry it once fixed. To leave it out from the start, push the tag with `-o ci.variable="SKIP_IOS_SHIP=true"`.                                              |
| The catalog still shows the previous release                                                       | It advances only after all publishers succeed. Retry any failed publisher, then `release:channels`. A catalog upload failure leaves the old catalog intact; the already published updater feeds and EAS updates still work.  |
| `docker:publish` says the branch has moved on                                                      | Nothing to do: the newer commit's pipeline moves the tag.                                                                                                                                                                    |
| `sdk:build` or `sdk:publish` refuses to publish a file                                             | `check:package` found something outside the published paths, or a name that looks like a secret. Remove it from `sdk/dist` or `sdk/src` (or fix `files` in `sdk/package.json`), then push.                                   |
| `sdk:publish` fails with a 401 or 403 from npm                                                     | `NPM_TOKEN` has expired or can't publish to the `refract-chat` org. Replace it, then retry the job.                                                                                                                          |
| "AWS credentials are not set", "EXPO_TOKEN is not set" or "NPM_TOKEN is not set" on the release MR | Check that both branches are protected and MR pipelines can access protected resources. See [Setup](#setup).                                                                                                                 |
| "No `<channel>` feed was built"                                                                    | Retry both package jobs before retrying the publisher.                                                                                                                                                                       |
| An app didn't get an update                                                                        | **Desktop:** check that its channel is in `channels.json` and that the channel's feed is uploaded. **Mobile:** the build's runtime version differs, because the native code changed since it was built, so make a new build. |
| `release:gitlab` failed                                                                            | Retry it. If the release was made after all, delete it under **Deploy → Releases** first.                                                                                                                                    |
| A tag was refused                                                                                  | See [Cutting a release](#cutting-a-release).                                                                                                                                                                                 |

## Setup

GitLab settings:

- **Protected branches** `main` and `develop`, merged through merge requests.
- **Protected tags** `v*`, so a release tag gets the signing key and publishing secrets.
- **Default branch:** optional, `develop`, so new merge requests target it. CI doesn't depend on it.
- **Container registry cleanup policy:**
  - keep tags matching `^(latest|develop|\d+\.\d+(\.\d+)?)$`
  - remove everything else after 14 days: per-build prerelease versions and older branch channels
  - the registry holds only the server image and `website`: the build cache is stored inline in those images
- **Runner:** the image jobs (`.docker` in `.gitlab-ci.yml`) run only on runners tagged `docker`, which must allow `docker:*-dind` to run privileged (`services_privileged`). Every other job is untagged, so a runner must be set to run untagged jobs.
- **GitLab 18.4 or later**, where the `release` keyword runs `glab` (GitLab's CLI image) rather than the deprecated release-cli.
- **`INSTALL_URL`** (top of `.gitlab-ci.yml`) is the install bucket's public address, used by the catalog and the release's links.

CI/CD variables:

| Variable                                     | Used for                                                                                                      | Settings          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------- |
| `CS_ENC_KEY`, `CS_KEY_PWD`                   | signing the desktop app (`electron/scripts/codesign.sh`)                                                      | masked, protected |
| `APP_S3_BUCKET_NAME`, `AWS_DEFAULT_REGION`   | the install bucket                                                                                            |                   |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | uploading installers, feeds and the shared catalog                                                            | masked, protected |
| `EXPO_TOKEN`                                 | publishing mobile updates and queueing native builds                                                          | masked, protected |
| `NPM_TOKEN`                                  | publishing `@refract-chat/sdk`: a granular npm token with read and write on the `refract-chat` org's packages | masked, protected |
| `GOOGLE_SERVICES_JSON`                       | production Firebase config for native-build fingerprint checks                                                | File, protected   |

The registry login uses `CI_REGISTRY_USER` / `CI_REGISTRY_PASSWORD`, which every pipeline has.

Native iOS submission uses the App Store Connect API key assigned to this app in EAS, plus the public `ascAppId` in `mobile/eas.json`. Routine CI builds reuse EAS's remote signing credentials, so they do not require an interactive Apple login. Complete [the one-time mobile credential setup](mobile-releases.md#native-builds-from-gitlab-ci) before creating the next release tag. `GOOGLE_SERVICES_JSON` must also exist as a File variable in EAS's production environment with identical contents. Optional Apple API key variables for automated signing repairs are documented in the same setup guide.

**Protected variables in the release MR.** Keep the signing and publishing variables protected. Protect both `develop` and `main`, then enable **Settings → CI/CD → Variables → Allow merge request pipelines to access protected variables and runners**. The pipeline must be triggered by someone with push/merge access to `main`, and both branches must belong to this project. See [GitLab's protected resources for MR pipelines](https://docs.gitlab.com/ci/pipelines/merge_request_pipelines/#control-access-to-protected-variables-and-runners). Feature MRs have no publishing jobs. A tag pipeline refuses to build an unsigned desktop release.

## Files

| File                            | What it does                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `.gitlab-ci.yml`                | the pipeline: CHECKS, then RELEASE, whose header has the matrix above. The Docker build and the GitLab Release are written out there. |
| `scripts/release.sh`            | `meta` decides the version and channel; `catalog` builds platform details and `list` updates `channels.json`                          |
| `scripts/release.test.mjs`      | tests catalog publication and desktop download links against a local mock bucket                                                      |
| `electron/scripts/release.sh`   | versions and publishes the desktop app                                                                                                |
| `electron/scripts/codesign.sh`  | signs the desktop app                                                                                                                 |
| `sdk/scripts/check-package.mjs` | refuses an SDK package holding anything but what it means to publish                                                                  |
| `mobile/eas.json`               | which channel each mobile build follows                                                                                               |
| `Dockerfile`                    | the server image                                                                                                                      |
