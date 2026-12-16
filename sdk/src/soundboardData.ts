import type { ISoundboardSound } from "./types/api.base.js";
import { isGuidOfType } from "./guid.js";

/** Mobile clips and desktop entrances use IDs; receivers resolve the server's own soundboard. */
export const SOUNDBOARD_DATA_TOPIC = "refract.soundboard.v1";
export interface ISoundboardData {
  serverId: number;
  /** The server's identity across instances; serverId is only a local database ID. */
  serverGuid?: string;
  soundId: number | null;
  sequence: number;
  /** Only the server-announced clip, once per connection, can bypass a peer's soundboard mute. */
  kind?: "entrance";
}

/** These are LiveKit's server-issued permissions, never values taken from a packet. */
export function canSendSoundboardData(
  permission: { canPublish?: boolean; canPublishData?: boolean; canPublishSources?: number[] } | undefined,
): boolean {
  return (
    permission?.canPublish === true &&
    permission.canPublishData === true &&
    // UNKNOWN (0) is granted only with speak and use_soundboard in server voice channels.
    (!permission.canPublishSources?.length || permission.canPublishSources.includes(0))
  );
}

export function parseSoundboardData(payload: Uint8Array): ISoundboardData | null {
  if (payload.byteLength > 512) return null;
  try {
    const value = JSON.parse(new TextDecoder().decode(payload));
    const positive = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
    if (!value || !positive(value.serverId) || !positive(value.sequence)) return null;
    if (value.serverGuid !== undefined && !isGuidOfType(value.serverGuid, "server")) return null;
    if (value.soundId !== null && !positive(value.soundId)) return null;
    if (value.kind !== undefined && value.kind !== "entrance") return null;
    if (value.kind === "entrance" && value.soundId === null) return null;
    return {
      serverId: value.serverId,
      ...(value.serverGuid !== undefined ? { serverGuid: value.serverGuid } : {}),
      soundId: value.soundId,
      sequence: value.sequence,
      ...(value.kind === "entrance" ? { kind: "entrance" as const } : {}),
    };
  } catch {
    return null;
  }
}

/** Owns cancellation across downloads, replacement clips, permission changes and leaving a call. */
export class SoundboardDataReceiver<Prepared> {
  private readonly requests = new Map<string, number>();
  private readonly sequences = new Map<string, number>();
  private readonly playing = new Map<string, () => void>();
  private readonly entrances = new Set<string>();
  private readonly clips = new Map<string, boolean>();
  private disposed = false;

  constructor(
    private readonly options: {
      serverId: number;
      serverGuid?: string;
      allowed: (identity: string) => boolean;
      muted?: (identity: string) => boolean;
      /** Read from the participant's server-issued ENTRANCE_SOUND_ATTRIBUTE. */
      entranceSound?: (identity: string) => number | null;
      sounds: () => Promise<ISoundboardSound[]>;
      prepare: (sound: ISoundboardSound) => Promise<Prepared>;
      play: (identity: string, sound: ISoundboardSound, prepared: Prepared, entrance: boolean) => () => void;
    },
  ) {}

  async receive(payload: Uint8Array, identity: string): Promise<void> {
    const message = parseSoundboardData(payload);
    if (
      this.disposed ||
      !message ||
      (message.serverGuid !== undefined
        ? message.serverGuid !== this.options.serverGuid
        : message.serverId !== this.options.serverId) ||
      !this.options.allowed(identity) ||
      message.sequence <= (this.sequences.get(identity) ?? 0)
    )
      return;
    this.sequences.set(identity, message.sequence);
    const entrance =
      message.kind === "entrance" &&
      !this.entrances.has(identity) &&
      this.options.entranceSound?.(identity) === message.soundId;
    // Unverified/repeated entrance labels remain ordinary clips, so they can never bypass a mute.
    if (entrance) this.entrances.add(identity);
    if (!entrance && this.options.muted?.(identity)) {
      // Muted manual clips must not interrupt an entrance that is still playing.
      if (!this.clips.get(identity)) this.stop(identity);
      return;
    }
    this.stop(identity);
    if (message.soundId === null) return;
    this.clips.set(identity, entrance);
    const request = this.requests.get(identity);
    const startedAt = Date.now();
    const current = () =>
      !this.disposed &&
      this.requests.get(identity) === request &&
      this.options.allowed(identity) &&
      (entrance || !this.options.muted?.(identity)) &&
      Date.now() - startedAt < 10_000;
    const sounds = await this.options.sounds();
    if (!current()) return;
    const sound = sounds.find((entry) => entry.id === message.soundId && entry.serverId === this.options.serverId);
    if (!sound) return;
    const prepared = await this.options.prepare(sound);
    if (current()) this.playing.set(identity, this.options.play(identity, sound, prepared, entrance));
  }

  stop(identity: string): void {
    this.requests.set(identity, (this.requests.get(identity) ?? 0) + 1);
    this.playing.get(identity)?.();
    this.playing.delete(identity);
    this.clips.delete(identity);
  }

  /** A new connection with the same identity starts its own sequence at one. */
  forget(identity: string): void {
    this.stop(identity);
    this.sequences.delete(identity);
    this.entrances.delete(identity);
  }

  refresh(): void {
    for (const identity of this.requests.keys()) {
      if (!this.options.allowed(identity) || (!this.clips.get(identity) && this.options.muted?.(identity)))
        this.stop(identity);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const identity of this.requests.keys()) this.stop(identity);
  }
}
