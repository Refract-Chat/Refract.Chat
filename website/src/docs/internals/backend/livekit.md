# LiveKit

Server bots join voice like people: the same entry token, webhook and reconciliation,
with their BOT credential as the parent instead of a login session. See
[voice authorisation](../voice-authorization.md) for the lifecycle
and how removal revokes the tokens LiveKit refreshed, for bots too.

## API Endpoint

| Method | Endpoint                           | Auth | Notes                                 |
| ------ | ---------------------------------- | ---- | ------------------------------------- |
| `GET`  | `/api/v1/livekit/token/:channelId` | JWT  | Requires channel `connect` permission |

## Webhook Endpoint

LiveKit webhook listener is a separate Express server.

| Method | Endpoint           | Notes                                      |
| ------ | ------------------ | ------------------------------------------ |
| `POST` | `/livekit/webhook` | Raw body + `Authorization` header required |

Default port is `LIVEKIT_WEBHOOK_PORT` (default `8779`), intended for internal/private network use.

## Inbound Webhook Event Mapping

| LiveKit Event                      | Backend Action                 | Socket Event                 |
| ---------------------------------- | ------------------------------ | ---------------------------- |
| `room_started`                     | Resolve channel by `room.name` | `channel:room:started`       |
| `room_finished`                    | Clear live channel data        | `channel:room:finished`      |
| `participant_joined`               | Add user to live channel       | `channel:participant:joined` |
| `participant_left`                 | Remove user from live channel  | `channel:participant:left`   |
| `track_published` (mic)            | Add audio stream               | `channel:user:audio:start`   |
| `track_published` (camera)         | Add webcam stream              | `channel:user:webcam:start`  |
| `track_published` (screen_share)   | Add screen stream              | `channel:user:screen:start`  |
| `track_unpublished` (mic)          | Remove audio stream            | `channel:user:audio:stop`    |
| `track_unpublished` (camera)       | Remove webcam stream           | `channel:user:webcam:stop`   |
| `track_unpublished` (screen_share) | Remove screen stream           | `channel:user:screen:stop`   |

## Connection recovery

- The SDK bounds session renewal and roster requests to 15 seconds, voice tokens to 30, and mute, deafen and AFK writes to 10, so retries recover instead of waiting indefinitely. A timeout is a connection failure, not proof that a login expired.
- Replacing a login or instance drops pending retries, and replacing a socket detaches its listeners. Handshake failures fall back to polling.
- A `participant_left` webhook checks that the identity is absent from LiveKit before removing it, and `track_unpublished` removes only the matching track. Provider outages leave presence repair to reconciliation.
- Federated server-channel joins require the owner's approved voice URL and the requested channel GUID in the response.

If someone seems to join a separate room, compare the channel GUID, the voice URL and LiveKit's room and participant SIDs across clients and workers: public signalling and `LIVEKIT_API_URL` must reach the same LiveKit. Never log access tokens or encryption keys.

## Voice mute/deafen indicators

Clients publish their mute and deafen state through `PATCH /api/v1/livekit/state/:channelId` (`isMuted`, `isDeaf`, and their current `participantSid`), resending after reconnects and every 30 seconds. The server checks call access and the caller's LiveKit connection, then broadcasts it to everyone who can see the call; for a federated call it is forwarded to the owner, whose updates are authoritative. Older snapshots never replace newer ones.

A deafened person always shows as muted too. Bots may use the same route in their own server's calls; a deafened bot keeps its own microphone state. Publishing or removing a microphone track also sets the muted indicator, for participants that report nothing.

## Voice AFK indicator

Server Settings → Overview has a Voice AFK timer: Off, 1, 5 (default), 10, 15, 30 or 60 minutes (`afkTimeoutSeconds`). Web and desktop clients report `isAfk` through `PATCH /api/v1/livekit/afk/:channelId`; every app, mobile included, shows it as a faded person with an icon before the name. It survives reconciliation, and clears when the timer is off. Keyboard, pointer, touch, wheel and microphone activity in Refract resets it. AFK doesn't move, mute or change anyone's status. Private calls use five minutes.

## Soundboard

How clips play is in [Soundboard](../features/soundboard.md). On the server side:

- The grant includes `UNKNOWN` in `canPublishSources`, the soundboard track's source, only when the member has both `speak` and `use_soundboard`. Losing either makes LiveKit unpublish the track, and receivers ignore soundboard data messages from anyone without it (`canSendSoundboardData`). Webhooks for this track record no stream.
- A join token carries the joining member's chosen entrance clip in the `entranceSound` participant attribute, if they may play it, so clients play it instead of the join cue.

## Streaming Limits

Instance admins set a bitrate ceiling for each kind of stream as the `streaming.*` instance settings (`PATCH /api/v1/admin/config`), in kbps. Unsaved values follow the SDK defaults.

| Setting              | Default | Range     | Applies to                          |
| -------------------- | ------- | --------- | ----------------------------------- |
| `screenShareMaxKbps` | 12000   | 250–50000 | Screen share video                  |
| `cameraMaxKbps`      | 3000    | 250–50000 | Camera video                        |
| `audioMaxKbps`       | 128     | 16–510    | Microphones and shared screen audio |

`GET /api/v1/instance` publishes them in bits per second as `streaming`. Each client holds its own quality choice under them when it publishes, and re-caps streams already running when `instance:settings:changed` arrives. They only lower a stream's bitrate, never raise it. LiveKit itself does not enforce them, so a modified client can ignore them.

## Screen Share Codecs

A screen share is published in the codec the sharer picks under **Advanced** in its stream settings. The default, **Automatic**, uses H.264 where the device has a hardware encoder for it at the chosen size and frame rate (MediaFoundation on Windows, VideoToolbox on macOS, VA-API on some Linux setups), and VP8 otherwise. VP9 and AV1 are only ever picked by hand. Under end-to-end encryption LiveKit sends no fallback codec, so a viewer that cannot decode them gets no picture. See `frontend/src/lib/screenShareCodec.ts`.

LiveKit only accepts the codecs in its `room.enabled_codecs`, and publishes in the first listed video codec when the chosen one isn't there. The example configs list VP8, H.264, VP9 and AV1; a config listing only VP8 keeps every share in VP8. The stats badge on a stream's title bar shows the codec actually in use, and the sharer is told once when a codec they picked by hand was refused.
