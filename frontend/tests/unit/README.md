# Frontend unit tests

Run `yarn test:unit` from `frontend/`. These use Node's built-in test runner with TypeScript stripping: no browser, backend or database. `*.test.ts` and `*.test.mjs` both run, locally and in CI.

Add a case to the existing file for its area rather than starting a new one. The file names say what each covers; the broad ones are:

- `profileStyle`: profiles, user records, member lists, the data stores, and the order of conversations and pinned servers
- `videoGrid`: calls, voice presence, microphone and sound volume, push to talk, and the floating stream player
- `composerParsing`: message formatting, links, commands, invite links, pickers and polls
- `visibleMessages`: read boundaries, and catching a channel up after a reconnect

A module under test must import its siblings with a `.ts` extension, since Node resolves nothing else.

Layout, scrolling and component behaviour belong in the [regression tests](../regression/README.md). How to run everything is in [Checks & tests](../../../website/src/docs/develop/checks.md).
