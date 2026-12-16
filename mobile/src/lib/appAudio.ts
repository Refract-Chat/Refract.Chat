import { Platform } from "react-native";
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from "expo-audio";

import type { AppSound } from "./sounds";

// copies of frontend/public/audio, kept in step by `yarn sync:sounds`
const SOURCES: Record<AppSound, number> = {
  achievement: require("../../assets/audio/achievement.wav"),
  call: require("../../assets/audio/call.wav"),
  ringback: require("../../assets/audio/ringback.wav"),
  pushToTalkPress: require("../../assets/audio/ptt_press.wav"),
  pushToTalkRelease: require("../../assets/audio/ptt_release.wav"),
  danger: require("../../assets/audio/danger.wav"),
  activityStart: require("../../assets/audio/activity_start.wav"),
  activityStop: require("../../assets/audio/activity_stop.wav"),
  activityJoin: require("../../assets/audio/activity_join.wav"),
  activityLeave: require("../../assets/audio/activity_leave.wav"),
  streamJoin: require("../../assets/audio/stream_join.wav"),
  streamLeave: require("../../assets/audio/stream_leave.wav"),
  streamStart: require("../../assets/audio/stream_start.wav"),
  streamStop: require("../../assets/audio/stream_stop.wav"),
  voiceJoin: require("../../assets/audio/voice_join.wav"),
  voiceLeave: require("../../assets/audio/voice_leave.wav"),
};

/**
 * The web's app sounds (frontend/src/lib/audio.ts), played on the phone.
 *
 * A call owns the audio session: LiveKit sets it up for voice when the call's
 * audio starts and shuts it down when it ends. Setting an audio mode would undo
 * that, and on Android it also switches the phone's audio out of call mode and
 * onto the loudspeaker. So the mode is set only between calls, and players never
 * shut the session down themselves. During a call, sounds play in the session
 * LiveKit set up.
 */
class AppAudio {
  private readonly players = new Map<AppSound, AudioPlayer>();
  // bumped by every play and stop, so a play still waiting for the mode can't outlast a stop
  private readonly requests = new Map<AppSound, number>();
  private volume = 1;
  private inCall = false;
  private mode: Promise<void> | null = null;

  /** Claim audio synchronously, then drain any mode change before LiveKit configures it. */
  beginCall(): Promise<void> {
    this.inCall = true;
    const pendingMode = this.mode;
    // iOS leaves the session set up for voice after a call, which would put sounds on the earpiece and
    // stop other apps' audio. Android keeps the mode, and setting it again could disturb another app's call.
    if (Platform.OS === "ios") this.mode = null;
    // Notification setup is optional; LiveKit can still configure voice if it failed.
    return pendingMode?.catch(() => undefined) ?? Promise.resolve();
  }

  endCall(): void {
    this.inCall = false;
    // A failed/cancelled join has no leave cue to restore iOS's playback mode.
    // Restore it here too, so a later video does not inherit an inactive call session.
    if (Platform.OS === "ios") this.prepare();
  }

  /** the user's notification volume, 0-1 */
  setVolume(volume: number): void {
    this.volume = volume;
    this.players.forEach((player) => (player.volume = volume));
  }

  /** set the mode before a call can start, so no sound in it changes how audio is handled */
  prepare(): void {
    this.ready().catch((error) => console.warn("couldn't set the audio mode", error));
  }

  play(sound: AppSound, { loop = false }: { loop?: boolean } = {}): void {
    const request = this.request(sound);
    const current = () => this.requests.get(sound) === request;
    this.ready()
      .then(async () => {
        if (!current()) return;
        const player = this.player(sound);
        player.volume = this.volume;
        player.loop = loop;
        // from the start, cutting off one still playing, as the web's `interrupt`
        if (player.currentTime > 0) await player.seekTo(0);
        if (current()) player.play();
      })
      .catch((error) => console.warn("couldn't play", sound, error));
  }

  stop(sound: AppSound): void {
    this.request(sound);
    const player = this.players.get(sound);
    if (!player) return;
    player.loop = false;
    player.pause();
  }

  private request(sound: AppSound): number {
    const request = (this.requests.get(sound) ?? 0) + 1;
    this.requests.set(sound, request);
    return request;
  }

  private ready(): Promise<void> {
    if (this.inCall) return Promise.resolve();
    this.mode ??= setAudioModeAsync({
      // the ring/silent switch silences them, as it does notifications
      playsInSilentMode: false,
      // over other apps' audio rather than stopping it; on Android, without taking audio focus
      interruptionMode: "mixWithOthers",
      allowsRecording: false,
      shouldPlayInBackground: false,
      shouldRouteThroughEarpiece: false,
    }).catch((error) => {
      this.mode = null;
      throw error;
    });
    return this.mode;
  }

  private player(sound: AppSound): AudioPlayer {
    let player = this.players.get(sound);
    if (!player) {
      // finishing must not end the session, which during a call is the call's
      player = createAudioPlayer(SOURCES[sound], { keepAudioSessionActive: true });
      this.players.set(sound, player);
    }
    return player;
  }
}

export const appAudio = new AppAudio();
