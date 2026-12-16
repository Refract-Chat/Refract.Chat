# Federation browser test

One scenario across two real instances: two people find each other, become friends, open a direct message and talk, entirely through the app, with everything arriving live over each instance's own socket. Nothing is mocked or intercepted.

Run it from `backend/`, which starts the instances and their web apps:

```sh
yarn test:federation --web
```

To run it against instances you started yourself, run this from `frontend/` with `FEDERATION_INSTANCES` set to at least two of them:

```sh
FEDERATION_INSTANCES='[
  { "web": "http://localhost:18805", "domain": "localhost:18805", "api": "http://127.0.0.1:18800/api/v1" },
  { "web": "http://localhost:18815", "domain": "localhost:18815", "api": "http://127.0.0.1:18810/api/v1" }
]' yarn playwright test --config playwright.federation.config.ts
```

Use only throwaway instances: it registers accounts and leaves them behind. Each needs open email registration, federation allowing the other, and its `web` address proxying `/api` and the federation routes to its own backend. `domain` is the instance's federation identity.

Reports go to `playwright-report/federation`. Traces kept from a failure can hold the test accounts' sessions.
