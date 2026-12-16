# Private media

All media is served through the API, so the storage behind it stays private. Setting up that storage, and the checks the server makes before it starts, is in [Media storage](../install/storage.md).

- **Message attachments** (`/api/v1/media/message_attachment/:guid`) need a session, and each request checks that the account can see the conversation. The answer is the bytes themselves with `private, no-store`, never a redirect or signed URL.
- **Public images** (avatars, banners, custom emoji, profile video posters) need no session, and browsers may cache them for five minutes (`private, max-age=300`). A replacement gets a new GUID and URL, so a removed image can stay in a browser's cache for up to five minutes.

**Other instances** fetch our files signed, at `/federation/v1/media/:guid`. An attachment goes only to an instance with someone who can see where it was posted; public images go as they would to anyone ([Federation](federation-protocol.md#media)).

A file someone has downloaded can't be taken back.

**On the web**, the SDK sends credentials only to the configured API. Image previews load when they come into view, other files only on download, and their blob URLs are revoked on removal, sign-out and after downloading.

**On mobile**, Android's image loader drops headers, so the app downloads an attachment with the session into its cache and shows it from there. Signing out deletes that cache.

**MP4 copies.** `/api/v1/media/message_attachment/:guid/playback` returns a WebM attachment as an H.264/AAC MP4, with the same access check. It's made with ffmpeg on first use (`backend/src/services/attachmentVideo.ts`), kept beside the original as `playback.mp4` and deleted with it. Conversion is limited: two at a time per process, two minutes per ffmpeg run, 256 MiB, 4096 pixels and 30 minutes of video. The apps play originals and don't call it.

**Rate limits.** Media requests have none by default; an admin can set one under **Manage instance → Config → Servers → Request limits**. Public media counts by network address, and attachments by account.

After changing the bucket or CDN, check a direct object URL anonymously (it must fail), and an API attachment URL anonymously (401) and as someone outside the conversation (404). An old CDN or reverse-proxy path in front of storage can still expose files, whatever the API does.
