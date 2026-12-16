# Message search

Message search runs on [Meilisearch](https://www.meilisearch.com). Every instance needs one, but it only holds an index rebuilt from MariaDB, so it needs no backup: delete its data and the backend rebuilds the index.

## Meilisearch holds ids, MariaDB holds the truth

```
search request ──▶ scope (channels the user can view) ──▶ Meilisearch: matching ids, best first
                                                                │
                      results ◀── re-check in MariaDB ◀─────────┘
```

1. **Scope.** The per-channel route has already checked `view_channel`. Global search lists every server channel the user can view (`PermissionService.getViewableChannelIds` for each of their servers) and their direct messages. A direct message whose history the user deleted (`ChannelMembers.clearedAt`) is only searched from that moment on.
2. **Index.** The scope goes to Meilisearch as a filter (`lib/search/meiliFilter.ts`, built only from checked integers), and the index answers with ids and match positions.
3. **Re-check.** The messages are loaded with `MessageService.listByIdsWithAuthor`, and any result that no longer exists, is hidden (`hiddenReason`), or is outside the scope is dropped.

Because of step 3, a stale index can only miss results, never show something it shouldn't: a deleted message, a moderator's hide, or a channel the user has lost access to. Bulk moderation (`MessageVisibilityService`) therefore needs no index update at all.

Each document is `{ id, channelId, serverId (0 for direct messages), authorId, createdAt, content, hasMedia }`. Mention and GIF tokens are replaced with spaces of the same length, so match offsets still point into the real content. Meilisearch reports offsets in UTF-8 bytes, and the backend converts them to JavaScript string indices. When a message has been edited since it was indexed, its match positions are left out.

## Keeping the index current

`services/messageSearchIndex.ts` owns every write.

- **Live writes**, after the database commits: `MessageService.create` and `update` (when content changes) index the message, `delete` removes it, and deleting a channel or server removes its documents by filter. These run in the background (`searchService.write`). They never slow down or fail the request, and they are skipped while Meilisearch is unreachable.
- **Reconcile**, in the cron worker (`-w cron`): every hour at :15 it re-indexes messages changed since the last pass (`updatedAt`, with five minutes of overlap). Once a day at 04:45 it also prunes indexed ids that no longer exist in the database. The watermark is kept in Redis; if it is lost, the next pass rebuilds the index.
- **Rebuild:** this happens on server start when the index was never finished. A marker document with id 0 is written last, so a half-built or wiped index is rebuilt; it lives in the index, so wiping the index wipes the marker too. It can also be run by hand with `yarn cli --reindex-search`. A Redis lock keeps two processes from rebuilding at once.
- **Losing Meilisearch's data while running:** the next live write recreates the index without its settings, and searches start failing. A failed search triggers a recovery, at most once a minute: settings are put back and, since the marker has gone too, the index is rebuilt. Each reconcile pass also re-applies the settings.
- **Changing the document shape or settings:** bump `SEARCH_INDEX_VERSION` in `lib/search/index.ts`. The new version is built as a new index (`refract_messages_v<N>`), and older versions with the same prefix are dropped.

## Running it

- **Development:** the `search` service in `backend/docker-compose.yaml` (port 7700, key `abc123456789xyz`), with `MEILI_URL` and `MEILI_MASTER_KEY` in `backend/.env`. It persists nothing, and the index rebuilds on the next start.
- **Production:** see [Message search](../configure/services.md#message-search).
- **Tests and e2e** use an in-memory engine (`lib/search/memoryEngine.ts`) that applies the same filter, so scope and permission behaviour is covered without a Meilisearch running. Set `TEST_MEILI_URL` (and `TEST_MEILI_MASTER_KEY`) to run the backend suite against a real one; tests use the `refract_test_` prefix so they never touch a development index.

The server and the cron worker refuse to start without `MEILI_URL`. If it is set but unreachable, they keep retrying in the background: searches answer `503 search_unavailable`, and chat carries on. See [the API reference](../extend/rest-api.md#search) for request and response shapes.

## In the app

- The channel header's search sidebar (`SearchSidebar`) searches that channel's whole history and jumps to a result.
- The launcher (Ctrl+K, `CommandLauncher`) adds a Messages section from global search under its people, conversation and server results. Picking one opens the conversation at that message (`shell.openMessage`).
- Both use `hooks/useMessageSearch.ts` (debounced, cancels stale requests, loads more on request) and `MessageSearchSnippet`, which marks the matches and shows mentions and GIFs as text.

Coverage: `backend/tests/api/search.test.ts`, the message search block in `backend/tests/api/message.test.ts`, `backend/tests/services/message-search-index.test.ts`, `backend/tests/lib/search.test.ts`, and the search specs in `frontend/tests/regression/celreview.spec.ts` and `shell.spec.ts`.
