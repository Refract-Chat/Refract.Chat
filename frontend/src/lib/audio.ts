import { Howl, Howler } from "howler";

import { soundVolume } from "./soundVolume";

// Howler pauses its AudioContext after 30 s of silence and restarts it on the next sound.
// When that pause or restart never settles (sleep and wake, an output device change),
// Howler stays mid-transition and every later sound waits on it until the page reloads.
// The context stays running instead; wakeContext covers the browser stopping it itself.
Howler.autoSuspend = false;

// Served from public/audio/; BASE_URL keeps this working under a URL prefix and in Electron.
const soundUrl = (name: string) => `${import.meta.env.BASE_URL}audio/${name}.wav`;

export const SOUND_ASSET_MAP = {
  achievement: soundUrl("achievement"),
  call: soundUrl("call"),
  ringback: soundUrl("ringback"),
  pushToTalkPress: soundUrl("ptt-press"),
  pushToTalkRelease: soundUrl("ptt-release"),
  danger: soundUrl("danger"),
  activityStart: soundUrl("activity-start"),
  activityStop: soundUrl("activity-stop"),
  activityJoin: soundUrl("activity-join"),
  activityLeave: soundUrl("activity-leave"),
  streamJoin: soundUrl("stream-join"),
  streamLeave: soundUrl("stream-leave"),
  streamStart: soundUrl("stream-start"),
  streamStop: soundUrl("stream-stop"),
  voiceJoin: soundUrl("voice-join"),
  voiceLeave: soundUrl("voice-leave"),
} as const;

export type AppSound = keyof typeof SOUND_ASSET_MAP;

export interface PlaySoundOptions {
  interrupt?: boolean;
  loop?: boolean;
  rate?: number;
  volume?: number;
}

type SoundAssetMap = Readonly<Record<AppSound, string>>;

export class HowlerAudio {
  private volume = 1;
  private muted = false;
  private readonly soundAssetMap: SoundAssetMap;
  private readonly howls: Partial<Record<AppSound, Howl>> = {};
  private callLoopSoundId: number | null = null;

  constructor(soundAssetMap: SoundAssetMap = SOUND_ASSET_MAP) {
    this.soundAssetMap = soundAssetMap;
  }

  preload(sound: AppSound): void {
    this.getHowl(sound);
  }

  preloadAll(): void {
    (Object.keys(this.soundAssetMap) as AppSound[]).forEach((sound) => {
      this.getHowl(sound);
    });
  }

  play(sound: AppSound, options: PlaySoundOptions = {}): number {
    const howl = this.getHowl(sound);
    HowlerAudio.wakeContext();

    if (sound === "call") {
      // Keep a single looping call ringtone until explicitly stopped.
      if (this.callLoopSoundId !== null && howl.playing(this.callLoopSoundId)) {
        return this.callLoopSoundId;
      }

      const callSoundId = howl.play();
      howl.loop(true, callSoundId);

      if (typeof options.volume === "number") {
        howl.volume(soundVolume(this.volume, options.volume), callSoundId);
      }

      if (typeof options.rate === "number") {
        howl.rate(HowlerAudio.clamp(options.rate, 0.5, 4), callSoundId);
      }

      this.callLoopSoundId = callSoundId;
      return callSoundId;
    }

    // Only cut a sound that is playing: while a play waits for the context to resume, Howler
    // queues a stop until after it, and that stop would then silence this sound as it starts.
    if (options.interrupt && howl.playing()) {
      howl.stop();
    }

    const soundId = howl.play();

    if (typeof options.volume === "number") {
      howl.volume(soundVolume(this.volume, options.volume), soundId);
    }

    if (typeof options.loop === "boolean") {
      howl.loop(options.loop, soundId);
    }

    if (typeof options.rate === "number") {
      howl.rate(HowlerAudio.clamp(options.rate, 0.5, 4), soundId);
    }

    return soundId;
  }

  stop(sound?: AppSound): void {
    if (sound) {
      if (sound === "call") {
        const callHowl = this.howls.call;
        if (callHowl && this.callLoopSoundId !== null) {
          callHowl.stop(this.callLoopSoundId);
          this.callLoopSoundId = null;
          return;
        }
      }

      this.howls[sound]?.stop();
      return;
    }

    Object.values(this.howls).forEach((howl) => howl?.stop());
    this.callLoopSoundId = null;
  }

  /** Control only this player's sounds, without muting calls or notifications. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    Object.values(this.howls).forEach((howl) => howl?.mute(muted));
  }

  /** the user's notification volume, 0-1, applied to every sound */
  setVolume(volume: number): void {
    this.volume = soundVolume(volume);
    Object.values(this.howls).forEach((howl) => howl?.volume(this.volume));
  }

  unload(sound?: AppSound): void {
    if (sound) {
      if (sound === "call") {
        this.callLoopSoundId = null;
      }

      this.howls[sound]?.unload();
      delete this.howls[sound];
      return;
    }

    this.callLoopSoundId = null;
    (Object.keys(this.howls) as AppSound[]).forEach((key) => {
      this.howls[key]?.unload();
      delete this.howls[key];
    });
  }

  private getHowl(sound: AppSound): Howl {
    const existing = this.howls[sound];
    if (existing) {
      return existing;
    }

    const howl: Howl = new Howl({
      src: [this.soundAssetMap[sound]],
      preload: true,
      volume: this.volume,
      mute: this.muted,
      // A failed fetch or decode leaves the Howl loading forever, holding every play in its
      // queue. Forget it, so the next play of this sound fetches the file again.
      onloaderror: (_id, error) => {
        if (this.howls[sound] !== howl) return;
        console.warn(`[audio] could not load the ${sound} sound:`, error);
        this.unload(sound);
      },
    });

    this.howls[sound] = howl;
    return howl;
  }

  /**
   * Howler notices only Safari's "interrupted" context. When the browser or system stops it
   * any other way, Howler would start sounds into the stopped context, never to be heard;
   * marked suspended, it resumes the context first and plays them once it runs.
   */
  private static wakeContext(): void {
    const howler = Howler as typeof Howler & { state?: string };
    if (howler.ctx?.state === "suspended" && howler.state === "running") {
      howler.state = "suspended";
    }
  }

  private static clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
  }
}

export const appAudio = new HowlerAudio();
