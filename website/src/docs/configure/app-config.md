# Instance settings

Everything an instance's admins may change is an instance setting: sign-in, registration, uploads, the soundboard, GIF search, profiles, voice and video, request limits and who to federate with. Set them in **Manage instance → Config**. They are saved in the database and apply at once, with no restart.

What only the server's operator decides, or what needs a restart, is in the [environment](environment.md) instead: where media is stored, the largest upload any setting may allow (`MEDIA_MAX_FILE_SIZE_MB`), whether federation runs at all, and the keys the server creates.

Secret settings (OAuth client secrets, the KLIPY key, the gifgooder token) are sealed with the instance's own key (in `DATA_DIR`) and never shown again: leave the field empty to keep what is saved. Keep that key file with your database backups, or secret settings must be entered again after a restore.

## Sign-in and registration

| Setting                            | Default | What it does                                                                                                                                         |
| ---------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.registrationPolicy`          | open    | Who can create an account. Invite-only and closed turn sign-up off, by email and by provider. One of open, invite-only, closed.                      |
| `auth.adminApprovalRequired`       | false   | An admin approves each new account before it can be used.                                                                                            |
| `auth.email.enabled`               | true    | Email and password sign-in. It can be turned off only while a sign-in provider is on, so someone can always sign in.                                 |
| `auth.email.verificationRequired`  | false   | New accounts confirm their email address before signing in, and sign-up stops revealing which addresses have accounts. Needs working email delivery. |
| `auth.email.resendCooldownSeconds` | 120     | Shortest gap between verification emails to one account. 30 to 86400.                                                                                |
| `auth.sessionIdleDays`             | 7       | A sign-in made without "remember me" ends after this long unused. 1 to 3650.                                                                         |

## Sign-in providers

A provider is a set of `auth.providers.<name>.*` settings, shown as one button on the sign-in page. `<name>` is up to 32 lowercase letters, numbers, hyphens or underscores, and appears in URLs: register `https://chat.example.com/oauth/<name>/callback` as the redirect URI with the provider. It is saved only with all of its required settings, and keeps the name once people have signed in with it. Any OpenID Connect or OAuth 2 provider works, such as Google, GitHub, Discord or Keycloak.

| Setting                              | Default              | What it does                                                             |
| ------------------------------------ | -------------------- | ------------------------------------------------------------------------ |
| `auth.providers.<name>.enabled`      | true                 | Offer this provider on the sign-in page.                                 |
| `auth.providers.<name>.type`         | oidc                 | OpenID Connect or plain OAuth 2. One of oidc, oauth2.                    |
| `auth.providers.<name>.position`     | 0                    | Order on the sign-in page, lowest first. 0 to 1000.                      |
| `auth.providers.<name>.clientId`     | none                 | The client ID.                                                           |
| `auth.providers.<name>.clientSecret` | none                 | The client secret. Secret: stored sealed, never shown again.             |
| `auth.providers.<name>.authUrl`      | none                 | Authorization endpoint.                                                  |
| `auth.providers.<name>.tokenUrl`     | none                 | Token endpoint.                                                          |
| `auth.providers.<name>.userInfoUrl`  | none                 | User info endpoint.                                                      |
| `auth.providers.<name>.idField`      | sub                  | The profile field that identifies the account, such as sub (OIDC) or id. |
| `auth.providers.<name>.scope`        | openid profile email | The scopes requested.                                                    |

## Servers and messages

| Setting                        | Default | What it does                                                                    |
| ------------------------------ | ------- | ------------------------------------------------------------------------------- |
| `servers.usersCanCreate`       | true    | Everyone can create servers. Moderators and admins always can.                  |
| `servers.joinDefault`          | false   | New accounts join the default server.                                           |
| `servers.defaultServerId`      | 0       | The server new accounts join; 0 for none.                                       |
| `servers.buzzEnabled`          | true    | /buzz, which shakes the other person's window in a direct message.              |
| `servers.buzzCooldownSeconds`  | 60      | Seconds between one person's buzzes in a conversation. 1 to 86400.              |
| `servers.botsPerServer`        | 50      | Bots a server may have, including disabled ones. 1 to 1000.                     |
| `servers.botsPerCreator`       | 10      | Bots one person may create in a server. 1 to 1000.                              |
| `servers.botTokenDays`         | 90      | How long a bot's token lasts, applied when it is created or rotated. 1 to 3650. |
| `servers.maxDistinctReactions` | 20      | Different reactions one message may have. 1 to 1000.                            |

## Uploads

| Setting                            | Default                                                                           | What it does                                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `uploads.maxFileSizeMb`            | 100                                                                               | Largest file anyone may upload, in MB. At most the server's upload ceiling.                                 |
| `uploads.maxAttachmentsPerMessage` | 10                                                                                | Files one message may carry. 1 to 100.                                                                      |
| `uploads.attachmentExtensions`     | png, jpg, jpeg, gif, webp, pdf, txt, md, json, csv, zip, mp4, webm, mp3, wav, ogg | File types accepted as attachments.                                                                         |
| `uploads.imageExtensions`          | png, jpg, jpeg, gif, webp                                                         | Image types accepted for avatars, icons and banners.                                                        |
| `uploads.emojiMaxImageBytes`       | 1048576                                                                           | Largest custom emoji image, in bytes. At most the server's upload ceiling.                                  |
| `uploads.emojiMaxArchiveBytes`     | 33554432                                                                          | Largest emoji pack archive, in bytes, also bounding its unpacked size. At most the server's upload ceiling. |
| `uploads.emojiMaxFilesPerImport`   | 250                                                                               | Emoji one import may add. 1 to 10000.                                                                       |
| `uploads.emojiMaxArchiveEntries`   | 1000                                                                              | Entries an emoji pack archive may hold. 1 to 100000.                                                        |

## Soundboard

| Setting                         | Default                                   | What it does                                                    |
| ------------------------------- | ----------------------------------------- | --------------------------------------------------------------- |
| `soundboard.maxDurationSeconds` | 30                                        | Longest sound, in seconds. 1 to 2147483.                        |
| `soundboard.maxFileSizeMb`      | 5                                         | Largest sound file, in MB. At most the server's upload ceiling. |
| `soundboard.maxSoundsPerServer` | 50                                        | Sounds one server may have. 1 to 10000.                         |
| `soundboard.audioExtensions`    | mp3, wav, ogg, webm, m4a, aac, flac, opus | Audio formats accepted.                                         |

## GIF search

| Setting               | Default | What it does                                                                                    |
| --------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `gifs.enabled`        | true    | GIF search in the composer, once a provider is set up.                                          |
| `gifs.contentFilter`  | medium  | How strictly KLIPY results are filtered. One of high, medium, low, off.                         |
| `gifs.klipyApiKey`    | none    | A KLIPY API key, free from https://partner.klipy.com. Secret: stored sealed, never shown again. |
| `gifs.gifgooderUrl`   | none    | A gifgooder server's address, with no path. Needs its token too.                                |
| `gifs.gifgooderToken` | none    | The token gifgooder's admin issued for this instance. Secret: stored sealed, never shown again. |

## Profiles

| Setting                      | Default | What it does                                                           |
| ---------------------------- | ------- | ---------------------------------------------------------------------- |
| `profiles.avatarMaxKb`       | 8192    | Largest profile picture, in KB. 16 to 51200.                           |
| `profiles.bannerMaxKb`       | 10240   | Largest profile banner, in KB. 16 to 51200.                            |
| `profiles.backgroundMaxKb`   | 10240   | Largest profile background, in KB. 16 to 51200.                        |
| `profiles.animatedImages`    | true    | Animated profile pictures and banners.                                 |
| `profiles.videoImages`       | false   | Video (WebM) profile pictures and banners. Needs ffmpeg on the server. |
| `profiles.videoMaxSeconds`   | 15      | Longer videos are cut to this when uploaded. 1 to 30.                  |
| `profiles.customCssEnabled`  | true    | Custom profile CSS.                                                    |
| `profiles.customCssMaxBytes` | 16384   | Largest custom profile CSS, in bytes. 1024 to 65536.                   |

## Voice and video

| Setting                        | Default | What it does                                         |
| ------------------------------ | ------- | ---------------------------------------------------- |
| `streaming.screenShareMaxKbps` | 12000   | Screen share bitrate ceiling, in kbps. 250 to 50000. |
| `streaming.cameraMaxKbps`      | 3000    | Camera bitrate ceiling, in kbps. 250 to 50000.       |
| `streaming.audioMaxKbps`       | 128     | Audio bitrate ceiling, in kbps. 16 to 510.           |

## Request limits

| Setting                                     | Default | What it does                                                                                       |
| ------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| `rateLimits.messagesPerMinute`              | 30      | New messages, forwards and polls per account per minute. 0 to 100000.                              |
| `rateLimits.messageActionsPerMinute`        | 120     | Reactions, edits, deletes, pins, votes and attachment uploads per account per minute. 0 to 100000. |
| `rateLimits.mediaRequestsPerMinute`         | 0       | Media views and downloads per minute. 0 to 100000.                                                 |
| `rateLimits.readsPerMinute`                 | 100     | Read requests per address per minute. 60 to 100000.                                                |
| `rateLimits.writesPerMinute`                | 30      | Write requests per address per minute. 10 to 100000.                                               |
| `rateLimits.uploadsPerMinute`               | 10      | Uploads per address per minute. 5 to 100000.                                                       |
| `rateLimits.adminRequestsPerMinute`         | 50      | Admin requests per address per minute. 20 to 100000.                                               |
| `rateLimits.signInsPer15Minutes`            | 10      | Sign-in and sign-up attempts per address per 15 minutes. 5 to 100000.                              |
| `rateLimits.sessionRefreshesPer15Minutes`   | 60      | Session renewals per address per 15 minutes. 20 to 100000.                                         |
| `rateLimits.signInStatusChecksPerMinute`    | 30      | Status polls while waiting on verification or approval, per address. 15 to 100000.                 |
| `rateLimits.emailVerificationsPer15Minutes` | 20      | Verification resends and link opens per address per 15 minutes. 5 to 100000.                       |
| `rateLimits.passwordResetsPerHour`          | 3       | Password reset requests and resets per address per hour. 2 to 100000.                              |

## Federation

| Setting                                | Default | What it does                                                                                                                                                                     |
| -------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `federation.enabled`                   | false   | Talk to other Refract instances. Applies at once; needs `BASE_DOMAIN` to be set.                                                                                                 |
| `federation.allowedInstances`          | none    | When not empty, only these instances may federate with this one. They skip approval.                                                                                             |
| `federation.blockedInstances`          | none    | Never federate with these, whatever the allow list says.                                                                                                                         |
| `federation.approvalRequired`          | true    | Each new instance waits for an admin to approve it, unless it is on the allow list. Off: new instances are trusted at once. A changed key always waits for an admin.             |
| `federation.unavailableAfterMinutes`   | 15      | An instance nothing has got through to for this long is marked unreachable: what is sent to it waits until it is back. 1 to 1440.                                                |
| `federation.unavailableProbeMinutes`   | 10      | How often an unreachable instance is checked, and what waits for it sent once it answers. 5 to 60.                                                                               |
| `federation.holdHours`                 | 4       | A message written for a channel on an instance that can't be reached is held here and sent when it answers. After this long it is given up on, and its writer is told. 1 to 168. |
| `federation.mediaPruneDays`            | 0       | Drop copies of other instances' media nobody here opened in this many days; 0 never. 0 to 100000.                                                                                |
| `federation.mediaPruneMaxGb`           | 0       | Drop the least recently opened copies while together over this many GB; 0 no limit. 0 to 1000000.                                                                                |
| `federation.requestsPerMinute`         | 600     | Requests from each other instance per minute. 100 to 100000.                                                                                                                     |
| `federation.mediaRequestsPerMinute`    | 1200    | Media fetches from each other instance per minute. 100 to 100000.                                                                                                                |
| `federation.activityRequestsPerMinute` | 3000    | Activity messages (what pages open together in a call send each other) from each other instance per minute. 100 to 100000.                                                       |
