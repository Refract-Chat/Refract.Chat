# Refract.Chat web app

The React web app: Vite, Tailwind and shadcn/Radix components, talking to the backend through `@refract-chat/sdk`. The desktop app packages its build, and the server image serves it.

## Setup

Build the SDK and start the backend first (see [Getting started](../website/src/docs/develop/getting-started.md)), then:

```sh
yarn install
yarn start   # http://localhost:3001, proxying /api (and the socket) to the backend on 8778
```

After changing the SDK, stop the dev server, run `./sync-sdk.sh` from the repository root, then `yarn start --force` and hard-reload the browser.

## Commands

| Command                           | What it does                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------- |
| `yarn start`                      | Vite dev server on port 3001                                                                        |
| `yarn start:second`               | A second dev server for the [second local instance](../website/src/docs/develop/second-instance.md) |
| `yarn build`, `yarn preview`      | Production build into `dist/`, with its third-party licences; serve that build                      |
| `yarn check:ts`                   | Type checks the app and the browser test suites                                                     |
| `yarn test:unit`                  | Unit tests in `tests/unit/`, with Node's test runner                                                |
| `yarn test`                       | Playwright end-to-end tests against a real backend with a fresh E2E database                        |
| `yarn test:regression`            | Playwright tests of the real components against a mocked server                                     |
| `yarn test:ui`, `yarn test:debug` | Playwright's UI and debug modes                                                                     |
| `yarn audit:unused`               | A static inventory of unused code; treat what it finds as candidates, not certainties               |
| `yarn ready`, `yarn ready:full`   | Format, type check, unit tests and build; then also E2E and regression                              |

The browser suites need the backend's Docker services and serve a built frontend, never the dev server: see [Checks & tests](../website/src/docs/develop/checks.md).

## Docs

- [Project structure](../website/src/docs/develop/project-structure.md#web-app): where things go in `src/`
- [Frontend data stores](../website/src/docs/internals/frontend/data-stores.md): how app data is held and kept current
- [Glass, blur & motion](../website/src/docs/internals/frontend/effects.md) and [Fusion](../website/src/docs/internals/frontend/fusion.md): the interface
