# Service layer

Services (`backend/src/services/`) hold the database access and domain logic: static classes, with no Express in them. Where they sit in a request is in [Project structure](../../develop/project-structure.md#backend). The conventions:

- **Authorisation isn't theirs.** A service doesn't check that the caller may do something, so every route needs its own middleware and checks.
- **Not found is `null`.** The controller turns it into a 404.
- **Expected failures** throw `ApplicationError(code, message, status)` (`lib/applicationError.ts`), which the error middleware sends as the response. Its message is shown to people, so never wrap an arbitrary exception in one. Anything else thrown becomes a 500.
- **Multi-step writes** run in `runTransaction` (`lib/transaction.ts`), which also queues writers on SQLite. Every query inside passes the `transaction`: there's no CLS, so one without it runs on another pooled connection, where on MariaDB it can wait on the transaction's own locks. Don't nest `runTransaction`, and retry by running the whole transaction again (`UserService.createLocalUser`). Socket events, pushes and search writes go out after the commit (`transaction.afterCommit`, or once `runTransaction` returns), so nothing announces a change that rolled back.
- **Never send a raw model.** Transforms choose the fields for each viewer: `UserService` has `transformToMinimal` (lists, embeds), `transformToStandard` (members, friends), `transformToPrivate` (yourself) and `transformToAdmin`. Controllers reply with `sendSuccess` and `sendError` (`lib/responseHelper.ts`), which also hide the status of anyone who masked it from the viewer.
- **Real-time events** go through `SocketService` (`services/socket.ts`): `emitToUser`, `emitToUsers`, `emitToFriends`, `emitToServer` and `emitToChannel`, the last reaching only people who can view the channel. Event names and payloads are the SDK's.
- **Changing access** means telling the cache: see [Permissions](permissions.md#invalidation) and [Gaining access](permissions.md#gaining-access).

Service tests are in `backend/tests/services/`, against a real in-memory database rather than mocks.
