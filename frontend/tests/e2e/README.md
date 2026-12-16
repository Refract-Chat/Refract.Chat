# End-to-end tests

Run `yarn test` from `frontend/`, after `yarn playwright install chromium firefox` once and `docker compose up -d` in `backend/` (for `redis_test`). Chromium and Firefox both run against the real web app and API. How it fits with the other suites is in [Checks & tests](../../../website/src/docs/develop/checks.md#web-app-tests).

- **Isolation:** the app runs on port 13101, the API on 18778 and the webhook listener on 18779, all on loopback. The runner never reuses a running server, and clears Redis database 4. Each run migrates a fresh database under `backend/.data/e2e/run-*`, which is kept for diagnosing failures.
- **Accounts:** register one per test with `account.ts`, so tests can't change each other's preferences or receive each other's events.
- **Presence:** wait for the first real presence event before testing live updates; visible navigation doesn't prove the socket is ready.
- **Voice** isn't tested here: a stand-in voice server returns an empty room list.

`PLAYWRIGHT_CHANNEL=chrome` uses your installed Chrome for Chromium. If Playwright's downloads don't work, `E2E_CHROMIUM_EXECUTABLE` and `E2E_FIREFOX_EXECUTABLE` point at browsers you extracted yourself.
