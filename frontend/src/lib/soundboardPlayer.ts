import { LocalAudioTrack, Track, type Room } from "livekit-client";
import { SOUNDBOARD_DATA_TOPIC, SOUNDBOARD_TRACK_NAME, type IMedia, type ISoundboardSound } from "@refract-chat/sdk";

import { acquireVoiceAudioContext } from "./micPipeline";
import { getAssetUrl } from "./media";
import { fadeOutClip, scheduleClipEnvelope } from "./clipEnvelope";
import { normalizeSoundboardBuffer } from "./soundboardNormalization";
import { entranceSoundActivity } from "./entranceSoundActivity";
import { serverStore } from "./stores/serverStore";

/**
 * Plays soundboard clips into the current call.
 *
 * Manual clips go out on a track of their own rather than through the microphone, so
 * they are heard while self-muted and never pass through the noise gate or
 * push-to-talk. Other clients play it like any other remote audio (livekit's
 * RoomAudioRenderer includes the Unknown source), and apply their per-person
 * volume reductions and deafening to it in ParticipantVolumeBridge. A boost
 * for a quiet microphone does not amplify soundboard clips.
 * Entrance clips use a separate, server-announced data message so listeners
 * can keep hearing them when they mute someone's manual soundboard clips.
 *
 * The track is published (muted) as soon as the call lets this client play, and
 * kept until the call ends: a muted opus track costs next to nothing, and
 * publishing takes long enough that doing it per sound would clip the start of
 * every one. It goes up ahead of the first clip, not with it, because listeners
 * subscribe to a new track a few hundred ms later: they would join the clip
 * part way through at full level, which is a pop, and LiveKit's gain for a newly
 * attached track starts at unity before settling to their volume.
 *
 * `SoundboardBridge` attaches the room while a call is running; outside a call
 * only `preview` works.
 */

/** how long after publishing the soundboard track listeners need to subscribe to it and settle their gain */
const SUBSCRIBER_SETTLE_MS = 800;

/** whether the call lets this client send soundboard clips: it grants that only with `speak` and `use_soundboard` */
export function canPlaySounds(room: Room) {
  const permissions = room.localParticipant.permissions;
  const sources = permissions?.canPublishSources;
  return (
    permissions?.canPublish === true &&
    (!sources?.length || sources.includes(Track.sourceToProto(Track.Source.Unknown)))
  );
}

type Attached = {
  room: Room;
  context: AudioContext;
  release: () => void;
  // the call mix, and a separate path for hearing it yourself
  send: MediaStreamAudioDestinationNode;
  monitor: GainNode;
  track: LocalAudioTrack | null;
  publishing: Promise<LocalAudioTrack> | null;
  publishedAt: number | null;
  sequence: number;
};

let attached: Attached | null = null;
let playing: { soundId: number; source: AudioBufferSourceNode; gain: GainNode; finishActivity?: () => void } | null =
  null;
let playRequest = 0;
let monitorLevel = 1;
// the one clip being previewed to yourself; starting another stops it
let previewing: { soundId: number; source: AudioBufferSourceNode } | null = null;
let previewRequest = 0;

// decoded clips, by guid; a clip's file never changes, so the cache never goes stale
const buffers = new Map<string, Promise<AudioBuffer>>();

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export async function decodeSoundboardSound(sound: ISoundboardSound, context: BaseAudioContext): Promise<AudioBuffer> {
  let pending = buffers.get(sound.guid);
  if (!pending) {
    pending = (async () => {
      // soundboard media is public, so no credentials go with it
      const url = getAssetUrl({ url: sound.url } as IMedia) ?? sound.url;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Couldn't download "${sound.name}".`);
      const buffer = await context.decodeAudioData(await response.arrayBuffer());
      // Normalize once, before the clip's saved volume. Preview, transmission
      // and the local monitor all use the same attenuated samples.
      return normalizeSoundboardBuffer(buffer);
    })();
    buffers.set(sound.guid, pending);
    // a failed download is tried again next time rather than remembered
    pending.catch(() => buffers.delete(sound.guid));
  }
  return pending;
}

async function ensurePublished(current: Attached): Promise<LocalAudioTrack> {
  if (current.track) return current.track;
  if (!current.publishing) {
    current.publishing = (async () => {
      const track = new LocalAudioTrack(current.send.stream.getAudioTracks()[0], undefined, true);
      try {
        // Its mute flag identifies who is playing a clip, including for late joiners.
        await track.mute();
        await current.room.localParticipant.publishTrack(track, {
          name: SOUNDBOARD_TRACK_NAME,
          source: Track.Source.Unknown,
          dtx: true,
        });
      } catch (error) {
        if (attached !== current) track.stop();
        current.publishing = null;
        throw error;
      }
      if (attached !== current) {
        await current.room.localParticipant.unpublishTrack(track, true).catch(() => {});
        track.stop();
        return track;
      }
      current.track = track;
      current.publishedAt = Date.now();
      return track;
    })();
  }
  return current.publishing;
}

function stopPlaying(immediate = false) {
  if (!playing) {
    void attached?.track?.mute();
    return;
  }
  const { source, gain, finishActivity } = playing;
  playing = null;
  finishActivity?.();
  immediate ||= source.context.state !== "running";
  try {
    source.stop(immediate ? source.context.currentTime : fadeOutClip(gain.gain, source.context.currentTime));
  } catch {
    /* already ended */
  }
  if (immediate) {
    void attached?.track?.mute();
    source.disconnect();
    gain.disconnect();
  }
  notify();
}

export const soundboardPlayer = {
  /** called by SoundboardBridge when a call starts */
  attach(room: Room) {
    if (attached?.room === room) return;
    this.detach();
    const { context, release } = acquireVoiceAudioContext();
    const send = context.createMediaStreamDestination();
    const monitor = context.createGain();
    monitor.gain.value = monitorLevel;
    monitor.connect(context.destination);
    attached = { room, context, release, send, monitor, track: null, publishing: null, publishedAt: null, sequence: 0 };
    notify();
  },

  /** publish the muted track before the first clip, so listeners have subscribed to it by then */
  async prepare(): Promise<void> {
    const current = attached;
    if (!current) return;
    try {
      await ensurePublished(current);
    } catch (error) {
      // play() tries again, and reports the failure if it persists
      console.warn("[soundboard] could not publish ahead of the first clip:", error);
    }
  },

  /** called by SoundboardBridge when the call ends */
  detach() {
    const current = attached;
    if (!current) return;
    attached = null;
    playRequest++;
    stopPlaying(true);
    const track = current.track;
    if (track) {
      void current.room.localParticipant.unpublishTrack(track, true).catch(() => {
        /* the room is already gone */
      });
    }
    current.send.stream.getTracks().forEach((mediaTrack) => mediaTrack.stop());
    current.monitor.disconnect();
    current.release();
    notify();
  },

  /** how loud you hear your own sounds, 0-1; 0 while deafened */
  setMonitorLevel(level: number) {
    monitorLevel = Math.max(0, level);
    if (attached) attached.monitor.gain.setTargetAtTime(monitorLevel, attached.context.currentTime, 0.02);
  },

  /** send a sound into the call, cutting off whichever one is still playing */
  async play(sound: ISoundboardSound, options: { entrance?: boolean } = {}): Promise<void> {
    const current = attached;
    if (!current) throw new Error("Join a voice channel to play sounds.");
    const request = ++playRequest;
    stopPlaying();
    const [buffer, track] = await Promise.all([
      decodeSoundboardSound(sound, current.context),
      options.entrance ? Promise.resolve(null) : ensurePublished(current),
    ]);
    // the call may have ended while the clip downloaded
    if (attached !== current || request !== playRequest) return;
    // A clip sent right after the track appears reaches listeners part way through.
    const settle = track ? (current.publishedAt ?? 0) + SUBSCRIBER_SETTLE_MS - Date.now() : 0;
    if (settle > 0) await new Promise((resolve) => setTimeout(resolve, settle));
    if (attached !== current || request !== playRequest) return;
    if (current.context.state === "suspended") await current.context.resume().catch(() => {});
    if (attached !== current || request !== playRequest) return;

    if (options.entrance) {
      // Entrance clips travel separately so a listener's soundboard mute never
      // silences them along with the manual clips on the Unknown audio track.
      await current.track?.mute();
      if (attached !== current || request !== playRequest) return;
      await current.room.localParticipant.publishData(
        new TextEncoder().encode(
          JSON.stringify({
            serverId: sound.serverId,
            serverGuid: sound.serverGuid ?? serverStore.get(sound.serverId)?.guid,
            soundId: sound.id,
            sequence: ++current.sequence,
            kind: "entrance",
          }),
        ),
        { reliable: true, topic: SOUNDBOARD_DATA_TOPIC },
      );
    } else await track?.unmute();
    if (attached !== current || request !== playRequest) return;
    const source = current.context.createBufferSource();
    source.buffer = buffer;
    const gain = current.context.createGain();
    const start = current.context.currentTime;
    scheduleClipEnvelope(gain.gain, Math.max(0, Math.min(100, sound.volume)) / 100, start, buffer.duration);
    source.connect(gain);
    if (!options.entrance) gain.connect(current.send);
    gain.connect(current.monitor);
    let finishActivity = () => {};
    source.onended = () => {
      finishActivity();
      source.disconnect();
      gain.disconnect();
      if (playing?.source === source) {
        playing = null;
        notify();
      }
      // An interrupted clip may finish fading while its replacement plays.
      if (!playing && attached === current) void track?.mute();
    };
    playing = { soundId: sound.id, source, gain };
    try {
      source.start(start);
      if (options.entrance) {
        finishActivity = entranceSoundActivity.start(current.room, current.room.localParticipant.identity);
        playing.finishActivity = finishActivity;
      }
    } catch (error) {
      gain.disconnect();
      stopPlaying(true);
      void track?.mute();
      throw error;
    }
    notify();
  },

  stop() {
    playRequest++;
    stopPlaying();
  },

  /** play a sound to yourself only, e.g. while managing the soundboard; stops any earlier preview */
  async preview(sound: ISoundboardSound, level = 1): Promise<void> {
    this.stopPreview();
    const request = previewRequest;
    const { context, release } = acquireVoiceAudioContext();
    try {
      const buffer = await decodeSoundboardSound(sound, context);
      if (context.state === "suspended") await context.resume().catch(() => {});
      // another preview started, or this one was stopped, while it downloaded
      if (request !== previewRequest) {
        release();
        return;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      const gain = context.createGain();
      const start = context.currentTime;
      scheduleClipEnvelope(
        gain.gain,
        (Math.max(0, Math.min(100, sound.volume)) / 100) * Math.max(0, level),
        start,
        buffer.duration,
      );
      source.connect(gain).connect(context.destination);
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
        release();
        if (previewing?.source === source) {
          previewing = null;
          notify();
        }
      };
      source.start(start);
      previewing = { soundId: sound.id, source };
      notify();
    } catch (error) {
      release();
      throw error;
    }
  },

  stopPreview() {
    previewRequest++;
    const current = previewing;
    if (!current) return;
    previewing = null;
    try {
      current.source.stop();
    } catch {
      /* already ended */
    }
    notify();
  },

  isAttached: () => attached !== null,
  playingSoundId: () => playing?.soundId ?? null,
  previewingSoundId: () => previewing?.soundId ?? null,

  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
