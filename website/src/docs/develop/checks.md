# Checks & tests

Every package has the same commands:

| Command             | What it does                                         |
| ------------------- | ---------------------------------------------------- |
| `yarn format:check` | Checks formatting with Prettier                      |
| `yarn format:write` | Formats every file in the package. **Changes files** |
| `yarn check:ts`     | Type checks                                          |
| `yarn test`         | Runs the package's tests                             |
| `yarn ready`        | Formats, type checks, tests and builds               |

## Before a pull request

There are two levels:

- **`./ready.sh`** (each package's `yarn ready`): formatting, type checks, unit tests and builds. Quick and light on the machine; run it before every push. It needs nothing running.
- **`./ready.sh --full`** (`yarn ready:full` in `backend` and `frontend`): adds the integration and browser suites, the backend tests, federation, E2E and regression. These are heavy; CI runs them in the merge queue before anything lands on `develop` anyway, so run them locally only to chase a failure. If `--full` passes, CI's checks pass too, except the [MariaDB migration checks](#mariadb-migrations).

Both sync the SDK first, run frontend before backend (so the federation suite reuses frontend's build), and finish with the release script tests. Every `ready` starts with `format:write`, so it rewrites files rather than only checking them. In a dirty tree, use `format:check` or format only what you changed.

To check only the packages you changed, with the SDK synced first:

```sh
yarn --cwd sdk check:ts && yarn --cwd sdk test
yarn --cwd backend check:ts && yarn --cwd backend test
yarn --cwd frontend check:ts && yarn --cwd frontend build
yarn --cwd mobile check:ts && yarn --cwd mobile check:bundle
```

### What needs to be running

Start the backend's dependencies first: `docker compose up -d` in `backend/`.

- **`redis_test`** (`127.0.0.1:16389`) is used by every suite that needs Redis. Each suite keeps to its own database numbers, so suites run one after another never meet:

  | Suite                       | Databases |
  | --------------------------- | --------- |
  | backend tests (shared mode) | 0         |
  | frontend E2E                | 4         |
  | backend federation          | 10 and up |

- **MinIO** (`9000`) is used by the backend's S3 tests.
- **`redis-server` installed locally** (`pacman -S redis`, `apt install redis-server`) is optional. With it, backend tests run in parallel workers with a Redis process each, as in CI. Without it they run in one worker against `redis_test`, which is slower.

The runners never start containers themselves, and you should leave Docker alone during a run: a new container's network interface makes a browser running alongside abort its requests (`net::ERR_NETWORK_CHANGED`), which fails the E2E and regression suites.

## Backend tests

`yarn test` (or `yarn test:all`, the same) runs every backend test, split between two workers. Use these commands rather than Mocha directly: the runner sets up each worker's isolation and cleans up after it.

```sh
yarn test tests/api/channel.test.ts      # just these files
yarn test --grep "private channel"       # filter by name
yarn test --jobs 1                       # one worker, on a constrained machine
yarn test --shard 1/3 --forbid-only      # a third of the files, as a CI shard
yarn test --list --shard 1/3             # what would run, without starting anything
yarn test:watch tests/api/channel.test.ts
yarn test:seed                           # the demo seed against every migration
```

Shards split the sorted file list without overlap. `--grep`, `--require`, `--timeout` and `--reporter` are Mocha's; use `--jobs`, never Mocha's `--parallel`, which would share a worker's isolated services. A filter that runs no tests fails.

**Each worker is isolated.** It has its own in-memory SQLite database, Redis, media directory, S3 bucket, environment file and search-index prefix, so concurrent runs and federation instances never touch each other's data. With `redis-server` installed each worker starts its own; without it the runner uses one worker against `redis_test`. Instance settings start at their defaults for every test: `setTestConfig()` saves some, and `withEnvironment()` changes an operator setting such as media storage for one test. Never point tests at real configuration or services: the reset helper refuses any database but in-memory SQLite. S3 media tests need the test MinIO, and video ones ffmpeg.

`tests/standalone.json` lists the tests that own their fixtures (schema, migration and small library tests). They run without Redis or the application's hooks. A new file is an integration test until it's reviewed and added there. A failed run keeps every worker's log in the temporary directory it prints; a passing run removes them.

**Writing a regression test.** Test what someone would observe: an unauthorised request is refused, a role grant shows the member and what they may do, an invite survives a lost reply, a migration keeps an existing row. Hold a race at its exact point with a promise instead of sleeping. Stub only remote transport failures, so the real service, database and permission logic run. Putting the original fault back should make the test fail. Mocha's deadlines catch a stalled operation; they don't measure speed, and nothing is retried.

## Web app tests

| Command                | What it runs                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `yarn test:unit`       | Unit tests in `tests/unit/`, with Node's built-in test runner                                        |
| `yarn test`            | Playwright end-to-end tests against a real backend, started with a fresh E2E database                |
| `yarn test:regression` | Playwright tests of the real components against a mocked server. Doesn't touch your development data |

The end-to-end suite starts its own backend through `backend/scripts/e2e-setup.mjs`, with a freshly migrated SQLite database holding one test administrator, and serves the app on port 13101. It never reuses a running server or your development database.

### The browser suites serve built frontends

No browser suite uses the Vite dev server. On a dev server, every fresh browser context fetches and compiles hundreds of source modules, so a suite's load grows with each test and each worker.

- **E2E** (`yarn test`) and **federation** (`test:federation --web`) serve the production build in `frontend/dist/` with `vite preview`. Federation's three instances each preview that same build, behind their own backend proxy.
- **Regression** (`yarn test:regression`) builds its fixture pages into `frontend/dist-regression/` (`vite.regression.config.ts`, minified with names kept, so traces and stack traces still read) and previews them. Its fixtures swap modules through that config, so it can't share the app build.
- `./ready.sh` builds `dist/` once, in frontend's `ready`, then sets `REFRACT_PREBUILT=1` so E2E and federation reuse it. Run on their own (as in CI), those suites build first. Don't set `REFRACT_PREBUILT` yourself unless `dist/` is current: they would test an old build.
- A spec can't `import("/src/...")` in the page, as no such URLs exist in a build. Put what it needs on the fixture's `window` hook (`regression`, `shellHarness`, `modernVoiceTest`, …) instead.
- Regression runs two workers locally, as each CI job does; `--workers` overrides it.

To work on a fixture with reloads, run `yarn vite --config vite.regression.config.ts` and open `http://127.0.0.1:3107/tests/regression/<page>.html`. Interactive federation instances (`yarn instances --web`) still use dev servers.

## Waiting in tests

Browser suites share `frontend/playwright.timeouts.ts`: 120 seconds per test, 20 per assertion, 30 per action, 60 per navigation and 180 for a server to start; federation allows 25 seconds per assertion for delivery between instances. These are ceilings, not delays: a passing check finishes at once. There is no whole-suite cutoff, so adding tests never shortens the time later ones get. Each CI job has a 30-minute ceiling instead, a newer commit cancels obsolete jobs, and nothing is retried, so a failure stays visible. Backend tests have Mocha's 15 seconds each, and a setup step that takes more than 5 seconds logs its name, so a stalled database, Redis or media operation shows which it is.

Wait for something you can observe rather than sleeping: an authenticated socket before a presence change, ordered socket barriers before checking that nothing leaked, settled layout before measuring it. To test a loading state, hold the fixture's response until the test releases it. Audio harnesses wait for rendered audio time and worklet samples, not the clock, and expiry tests move a mock clock around the real expiry handler. Keep bounded watchdogs for stalled services and audio graphs, with errors that name what stopped.

## Test environment variables

None of these are needed for a normal run.

| Variable                                                             | Default                     | What it is                                                                      |
| -------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------- |
| `TEST_JOBS`                                                          | `2`                         | Backend test workers; `--jobs` overrides it                                     |
| `TEST_REDIS_URL`                                                     | `redis://127.0.0.1:16389/0` | The Redis backend tests share when `redis-server` isn't installed               |
| `TEST_REDIS_BINARY`                                                  | `redis-server`              | The Redis each backend worker starts                                            |
| `TEST_S3_ENDPOINT`                                                   | `http://127.0.0.1:9000`     | The MinIO for S3 tests                                                          |
| `TEST_MEILI_URL`, `TEST_MEILI_MASTER_KEY`, `TEST_MEILI_INDEX_PREFIX` | none                        | A real Meilisearch for the search tests, which otherwise use an in-memory index |
| `TEST_LOG_LEVEL`                                                     | `error`                     | The backend's log level during tests; `debug` to diagnose a failure             |
| `E2E_REDIS_URL`                                                      | `redis://127.0.0.1:16389/4` | The Redis of the E2E suite's backend                                            |
| `FEDERATION_REDIS_URL`                                               | `redis://127.0.0.1:16389`   | The Redis of the federation suite's instances, which use databases 10 and up    |
| `PLAYWRIGHT_CHANNEL`                                                 | Playwright's browsers       | `chrome` to run the browser suites in your installed Chrome                     |
| `E2E_CHROMIUM_EXECUTABLE`, `E2E_FIREFOX_EXECUTABLE`                  | Playwright's browsers       | Another Chromium, or Firefox, for the browser suites                            |
| `REFRACT_PREBUILT`                                                   | unset                       | Set by `./ready.sh` so E2E and federation reuse `frontend/dist/` (see above)    |

## CI jobs and where each runs locally

| When                                                                          | What runs                                   |
| ----------------------------------------------------------------------------- | ------------------------------------------- |
| a push to a branch with no PR open (`branch.yml`)                             | the quick checks for what changed           |
| a pull request (`ci.yml`)                                                     | the quick checks for what changed           |
| the merge queue into `develop`                                                | every check, on the merged result           |
| a ready PR into `main`, a merge to `develop`, a release tag, **Run workflow** | every check                                 |
| the `develop → main` PR                                                       | nothing: `develop`'s run checks its commits |

What changed is measured from the merge base with the PR's target (`develop` for a branch push), in `.github/scripts/plan.sh`; a change under `.github/` runs every quick check. `ci / checks` is the one status branch protection requires: it passes when every check that ran passed.

Steps marked _full_ run only in `ready:full` (`./ready.sh --full`).

| CI job                                | Local `ready` step                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `sdk-build`, `sdk`                    | `sdk`: `check:ts`, `tests/tsconfig.federation.json`, `test --forbid-only`, `build`, `check:package` |
| `backend`, `backend-tests`            | `backend`: `check:ts`, `test:all --forbid-only` (_full_)                                            |
| `backend-federation`                  | `backend`: `test:federation --instances 3 --web` (_full_)                                           |
| `frontend`                            | `frontend`: `check:ts`, `test:unit`                                                                 |
| the server image (frontend bundle)    | `frontend`: `build`                                                                                 |
| `frontend-e2e`, `frontend-regression` | `frontend`: `test` (E2E), `test:regression` (_full_)                                                |
| `electron`                            | `electron`: `check:ts`, `test`                                                                      |
| `mobile`, `mobile-bundle`             | `mobile`: `check:ts`, `test`, `check:bundle`                                                        |
| `website`                             | `website`: `check:ts`, `build`                                                                      |
| `release-scripts`                     | `ready.sh`: `node --test scripts/release.test.mjs scripts/eas-apple-auth.test.mjs`                  |
| `backend-migrations`                  | not run locally                                                                                     |

CI splits the backend and regression suites into three shards; locally each runs whole. A package's job runs its `format:check`, `check:ts` and tests after one install, and runs each even when an earlier one fails. Packaging and release jobs (Electron builds, mobile submissions, image and npm publishing) aren't checks and have no local step.

When you add a CI check, add it to that package's `ready` and to this table.

### MariaDB migrations

`backend-migrations` runs against MariaDB, the production dialect, on production's Node and a production install, with services of its own. `check-mariadb-migrations.mjs` runs every migration from empty and checks the migration ledger, undoes every migration and runs them again, and checks the calendar's foreign keys. `check-mariadb-calendar.mjs` deletes an event's channel while the event is being saved, a race SQLite's single writer can't reproduce, and checks that nothing is left dangling.

To run them yourself, start a disposable `mariadb:10.6.11` (`MARIADB_ROOT_PASSWORD=migration-test-only`) and a Redis, each on a loopback port other than its default. Then, from `backend/`, run `node scripts/check-mariadb-migrations.mjs` and `node scripts/check-mariadb-calendar.mjs` with `MIGRATION_TEST_HOST`, `MIGRATION_TEST_PORT` and `CALENDAR_TEST_REDIS_URL` set. They ignore `DATABASE_URL`, and create and remove only their own randomly named schemas.

### Hardware checks

`yarn --cwd electron test:screen-colors` checks Windows HDR screen capture: it compares known colour patches before and after local WebRTC encoding, which needs an HDR display CI doesn't have. See [HDR screen sharing](../internals/features/hdr-screen-sharing.md).

## Code style

Formatting, comments and conventions are in [Code style](guidelines/code-style.md).
