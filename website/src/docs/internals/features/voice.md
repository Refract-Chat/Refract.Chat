# Voice and streams

Calls in voice channels and private conversations: the microphone, what you hear, screen shares and the call's controls. Who may join and publish is enforced through LiveKit ([Voice authorisation](../voice-authorization.md)).

## Joining and moving

- **One call at a time.** When a person's join is authorised, any older connection of theirs in another room is removed, and that device is told why (`voice:disconnected`, reason `joined_elsewhere`; `LivekitRoomService.endOtherCalls`). Bots are exempt.
- **Moving members**: someone with `move_members` drags a participant onto another voice channel in the same server. The destination is granted for 60 seconds if the person couldn't otherwise see or join it, and the grant lasts while they're connected.
- **Rejoining**: if the app was closed, reloaded or disconnected mid-call, it offers "Reconnect to …" once, for ten minutes. Nothing rejoins without the click (`VoiceRejoinBridge`).
- **Voice previews**: a server's voice channels list who's in them before you join (`GET /api/v1/live/servers`).

## Your microphone

The microphone chain is `frontend/src/lib/micPipeline.ts` and `micProcessor.ts` (Settings → Audio):

- **Noise suppression**: off, standard (the browser's), or enhanced (RNNoise), the default.
- **Input volume**, applied by a gain stage.
- **Input mode**: voice activity with a sensitivity threshold, or push to talk. Under voice activity, an optional **push to mute** key holds the microphone shut while held. The gate runs in an audio worklet (`voiceGate.worklet.js`), so a hidden tab can't hold it open or shut.

## What you hear

- Everyone is played through the call's web audio mix, so each person's volume goes from 0 to 400% ([People](people.md)). Output, Voices and Streams levels apply on top.
- Speaking rings come from a small worklet on each microphone track (`transmitMeter.worklet.js`), not from polling.

## Streams

- **Quality**: camera and screen-share presets (720p to 1440p, 30 or 60 fps) pick the bitrate (`frontend/src/lib/screenShare.ts`). The instance caps them with the `streaming.*` settings, and clients only ever lower to the cap.
- **The stage** (`frontend/src/components/stage/`) shows the call's activity and each screen share as tiles, with everyone in the bottom bar. The first remote share is received straight away; others wait behind **Watch**, so a stream nobody looks at costs nothing.
- **Picture in picture**: leaving the call's page while watching a share keeps it playing in a small player you can move and dock to the call bar (`FloatingStreamPlayer`).
- **Viewers**: a share shows who's watching it. Each client publishes the streams it has on screen on a LiveKit data topic (`refract.stream-viewers`, `frontend/src/lib/streamViewers.ts`), since LiveKit doesn't tell a sharer who receives their stream.

## The call panel

The panel holds the call's title, mute, deafen and leave, and a drawer for camera, soundboard, screen share and activities. It turns compact on windows under 860 px tall or 900 px wide. It can be dragged loose, docked again and locked, and its placement is kept on the device (`frontend/src/lib/callBox.ts`). Right-clicking it, or yourself in a call, gives the devices, volumes and input mode.
