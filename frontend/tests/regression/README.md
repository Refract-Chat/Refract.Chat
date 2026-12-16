# Frontend regression tests

Run `yarn test:regression` from `frontend/`. The real components and providers run in a browser against a simulated sign-in, socket and API; any request a test didn't expect is blocked. Nothing touches a backend or your development data. How the suite is built and served, and how to work on a fixture with reloads, is in [Checks & tests](../../../website/src/docs/develop/checks.md#the-browser-suites-serve-built-frontends).

- `yarn test:regression <file.spec.ts> --repeat-each=3` checks a timing fix: every repetition must pass.
- `--workers=N` and `--shard=1/3` control how much runs.
- A failure keeps a trace and a screenshot in `test-results/`: open one with `yarn playwright show-trace <trace.zip>`. The next run replaces them.

## Fixtures

Each `*.html` page here is a fixture, with its `*-harness.tsx`; `index.html` is the main one, which loads extra scenarios from its query (`?federation`, `?accountRegression`, …). Import `test` and `expect` from `./test`: it fails a test on any uncaught error, rejected promise or page crash.

## Writing one

- **Use the smallest test that shows the problem.** Parsing, timers and state races belong in [unit tests](../unit/README.md), and the server's own rules in the backend's. Keep browser tests for component wiring, interaction and layout.
- **Test what someone can do,** by using the control and checking the result, rather than the exact list of buttons on screen, unless the order or membership is the point.
- **Wait for something visible** before using a fixture's controls: navigation doesn't prove React has mounted. Start listening for an event before the action that causes it.
- **Hold a mocked response** to check a loading state, then release it.
- **Prove the thing happened before checking that nothing did.** "The stale answer was ignored" passes too early unless the test waits for that answer to be processed; silence needs an audible control.
- **Never depend on speed.** Use `clockTest` and `installPausedClock` (`clock.ts`), which pause the clock before the page loads, and `observeTimeouts` to wait for a timer to be set before advancing it. Audio tests count rendered audio, not time.
- **Drag channels** with `dragLayoutItem` (`layout-drag.ts`): one quick movement can end before the drop is accepted.
- **Save screenshots** with `test.info().outputPath(...)`, so parallel tests don't overwrite each other.
