import type { Track } from "livekit-client";

/**
 * livekit's track sources and kinds, for modules the app loads at startup:
 * reading them from `Track.Source` would load all of livekit to get a few strings.
 */
const source = (value: `${Track.Source}`) => value as unknown as Track.Source;

export const TrackSource = {
  Microphone: source("microphone"),
  Camera: source("camera"),
  ScreenShare: source("screen_share"),
  ScreenShareAudio: source("screen_share_audio"),
} as const;

const kind = <K extends Track.Kind>(value: `${K}`) => value as unknown as K;

export const TrackKind = {
  Audio: kind<Track.Kind.Audio>("audio"),
  Video: kind<Track.Kind.Video>("video"),
} as const;
