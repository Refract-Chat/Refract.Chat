# Request and upload limits

How often people may send, and how big a request or upload may be. Most limits are [instance settings](app-config.md); two are ceilings the operator sets in the [environment](environment.md).

## Rate limits

- The limits are under **Manage instance → Config → Servers → Request limits**, with federation's on its own page. Each is listed, with its default, in [instance settings](app-config.md#request-limits).
- Messages, message actions and media requests may be set to 0, meaning unlimited. The general API and federation limits have a minimum each, so they can't be switched off.
- Requests are counted per account. Public media is counted per network address, since image requests carry no credentials. The counts are shared by every server process through Redis, and a change applies at once.
- Slow mode, buzz cooldowns and the [bot limits](../extend/bots.md#limits) apply as well.

## Sizes

- **JSON** request bodies and socket messages: at most `JSON_BODY_LIMIT_BYTES` (100 KiB by default), set in the environment. Compressed request bodies are refused.
- **Files**: `uploads.maxFileSizeMb` (100 MB by default; a MB here is 1,048,576 bytes), up to the operator's ceiling `MEDIA_MAX_FILE_SIZE_MB` (600 by default). A size above the ceiling is refused, and one saved before the ceiling was lowered is held to it.
- **Custom emoji and soundboard clips** have limits of their own (`uploads.emoji*`, `soundboard.*`), within the file limit.

An upload over a limit answers `413`, saying the limit.

## Uploads

Files are sent as raw bytes (`application/octet-stream`) to `POST /api/v1/media/pending` (`api.media.uploadMediaFile` in the SDK) or `POST /api/v1/emoji/import`. Sign-in and rate limits are checked before the body is read. If a batch of emoji images fails part way, what was already imported stays, and a retry skips it.

Uploads are held in memory before they're stored, so a higher file limit needs more memory for each upload in progress. Your [reverse proxy](../install/reverse-proxy.md#upload-size) must allow the same size.
