# Soundboard

Short clips a server's members play into its voice calls, and the entrance sound each person can have played when they join.

- **Managing** needs `manage_soundboard`, in Server Settings → Soundboard. A clip has a name, an emoji and a volume, and can sit in one of up to 100 categories. The `soundboard.*` settings limit clips: by default 5 MB, 30 seconds and 50 per server, in mp3, wav, ogg, webm, m4a, aac, flac or opus (`backend/src/services/soundboard.ts`). Changes reach members as `server:soundboard:updated`.
- **Playing** needs `use_soundboard` and `speak` in the channel. From the web and desktop, clips go out on a track of their own (`SOUNDBOARD_TRACK_NAME`), so they're heard while you're muted, and bypass the noise gate and push to talk. The track is published, silent, when the call starts, because publishing it per clip would cut off the start of each one. Entrance sounds, and every clip from a phone, travel instead as data messages naming the sound (`sdk/src/soundboardData.ts`), which each listener plays from its own copy.
- **Loudness**: clips are normalised to at most −20 dBFS in their loudest 50 ms and −3 dBFS at peak, then the clip's own volume applies (`frontend/src/lib/soundboardNormalization.ts`). Listeners hear them at their output and soundboard volumes, and a person's soundboard can be muted on its own ([People](people.md)).
- **Entrance sounds**: each person can pick one sound per server to play when they join its voice channels (the `entranceSounds` preference).
- **On a phone** the soundboard is one of the call's controls. iOS can't decode Ogg (which includes `.opus`) or WebM, and says so instead of playing nothing (`mobile/src/lib/soundFormat.ts`).
