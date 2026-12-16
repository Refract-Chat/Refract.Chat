/**
 * The page's side of the desktop app's local control (Stream Deck Control):
 * what it reports to programs on the same computer, and how it decides the
 * commands they send. website/src/docs/extend/local-control.md is the contract;
 * electron/src/main/localControl.ts checks everything again on its way out.
 *
 * components/LocalControlBridge gathers what these need from the app and does
 * what they decide. Kept free of React and the desktop bridge so they can be
 * tested on their own.
 */
import {
  AVATAR_SHAPE_PATHS,
  ChannelType,
  arrangeServerChannels,
  groupSoundboardSounds,
  type IAvatarShape,
  type IChannel,
  type IChannelCategory,
  type IMedia,
  type ISoundboardCategory,
  type ISoundboardSound,
} from "@refract-chat/sdk";

import { canUseCallSoundboard, type CallSoundboard, type CallStatus } from "./callBar.ts";
import type { Holds } from "./localControlLink.ts";

// ---- state ----

export interface LocalControlState {
  signedIn: boolean;
  call: {
    channelId: number;
    channelName: string;
    serverId: number | null;
    serverName: string | null;
    status: CallStatus;
  } | null;
  muted: boolean;
  deafened: boolean;
  streaming: boolean;
  camera: boolean;
  inputMode: "voiceActivity" | "pushToTalk";
  pushToTalkActive: boolean;
  pushToMuteActive: boolean;
  soundboard: { serverId: number; playingSoundId: number | null } | null;
  unread: number;
  mentions: number;
  /** the ids of the people (`callRoster`) the call shows as talking right now, in their order */
  speaking: readonly string[];
}

const NOBODY: readonly string[] = Object.freeze([]);

/** while nobody is signed in: exactly this, whatever the app last held */
export const SIGNED_OUT_STATE: LocalControlState = Object.freeze({
  signedIn: false,
  call: null,
  muted: false,
  deafened: false,
  streaming: false,
  camera: false,
  inputMode: "voiceActivity",
  pushToTalkActive: false,
  pushToMuteActive: false,
  soundboard: null,
  unread: 0,
  mentions: 0,
  speaking: NOBODY,
});

export interface StateInputs {
  signedIn: boolean;
  /** the call as the call bar shows it (lib/callBar), or null when it shows none */
  call: {
    channelId: number;
    title: string;
    serverId: number | null;
    serverName: string | null;
    status: CallStatus;
  } | null;
  microphoneEnabled: boolean;
  deafened: boolean;
  screenSharing: boolean;
  cameraEnabled: boolean;
  inputMode: "voiceActivity" | "pushToTalk";
  /** the holds in effect in the call, as its microphone reports them */
  activeHolds: Holds;
  /** what programs outside the app are holding */
  clientHolds: Holds;
  /** the call's soundboard, as the call bar's button has it */
  soundboard: CallSoundboard | null;
  playingSoundId: number | null;
  unread: number;
  mentions: number;
  /** who is talking (`speakingIds`) */
  speaking: readonly string[];
}

/**
 * The state a client is shown. Everything about a call is false without one,
 * and nobody is talking outside a connected one.
 * A hold is reported while the bound key or a client has it down, in a
 * connected call in the input mode it belongs to: a client's key lights for
 * the keyboard's press too, and for its own while the microphone is still off.
 * The soundboard is reported exactly while the call bar's button can be used.
 */
export function localControlState(inputs: StateInputs): LocalControlState {
  if (!inputs.signedIn) return SIGNED_OUT_STATE;
  const { call } = inputs;
  const connected = call?.status === "connected";
  const usable =
    connected && canUseCallSoundboard(inputs.soundboard, true) && inputs.soundboard!.serverId === call.serverId;
  return {
    signedIn: true,
    call: call && {
      channelId: call.channelId,
      channelName: call.title,
      serverId: call.serverId,
      serverName: call.serverId === null ? null : call.serverName,
      status: call.status,
    },
    muted: !!call && !inputs.microphoneEnabled,
    deafened: !!call && inputs.deafened,
    streaming: !!call && inputs.screenSharing,
    camera: !!call && inputs.cameraEnabled,
    inputMode: inputs.inputMode,
    pushToTalkActive:
      connected && inputs.inputMode === "pushToTalk" && (inputs.activeHolds.talk || inputs.clientHolds.talk),
    pushToMuteActive:
      connected && inputs.inputMode === "voiceActivity" && (inputs.activeHolds.mute || inputs.clientHolds.mute),
    soundboard: usable ? { serverId: inputs.soundboard!.serverId, playingSoundId: inputs.playingSoundId } : null,
    unread: inputs.unread,
    mentions: inputs.mentions,
    speaking: connected && inputs.speaking.length ? inputs.speaking : NOBODY,
  };
}

// ---- the people in the call ----

/** what local control needs of someone in the call (hooks/useCallPeople) */
export interface CallPersonInput {
  /** their voice identity, which is their user guid */
  identity: string;
  userId?: number;
  /** as the call shows them: their nickname in the call's server, else their username */
  name: string;
  isLocal: boolean;
  /** what lights their speaking ring */
  speaking: boolean;
}

/** what local control needs of someone's record: their picture, and the shape they chose for it */
export interface PictureOwner {
  icon?: IMedia | null;
  avatarShape?: IAvatarShape | null;
}

/** someone in the call as local control lists them, with the picture to make theirs from */
export interface RosterPerson {
  id: string;
  name: string;
  self: boolean;
  shape: IAvatarShape;
  /** the still of their picture (lib/media getStillUrl); null when they have none */
  picture: string | null;
}

/** someone in the call as the `people` message carries them */
export interface LocalControlPerson {
  id: string;
  name: string;
  self: boolean;
  shape: IAvatarShape;
  /** their picture as a 96 pixel PNG data URL, cut to their shape; null while it is made, or without one */
  avatar: string | null;
}

/** the longest id the protocol allows */
export const MAX_PERSON_ID_LENGTH = 64;

/** a 64-bit digest of text, as 16 hex digits: not for secrets, only to name something shortly */
function digest(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, "0") + (a >>> 0).toString(16).padStart(8, "0");
}

/**
 * Someone's id in `people`: their voice identity, which is their user guid,
 * the same for as long as they are in the call, reconnects included. A guid
 * names its instance, so one from an instance with a long name can be longer
 * than the protocol allows; that one is named by a digest of it instead,
 * which no guid can be mistaken for (a guid starts with its type).
 */
export function personId(identity: string): string {
  return identity.length > 0 && identity.length <= MAX_PERSON_ID_LENGTH ? identity : `~${digest(identity)}`;
}

/**
 * Everyone in the call, as local control lists them: in the order the
 * sidebar lists the call's people (components/shell/VoiceChannelEntry), which
 * is the call's own with whoever is in its activity first, each with their
 * name as the call shows it and their picture and its shape as their avatar
 * shows them. Their picture is only named here; it is made apart
 * (`AvatarStills`), so that talking, which changes the call's list every few
 * words, never has a picture made or sent again.
 */
export function callRoster(
  people: readonly CallPersonInput[],
  inActivity: readonly number[] | null | undefined,
  userOf: (userId: number) => PictureOwner | undefined,
  stillOf: (icon: IMedia | null) => string | null,
): RosterPerson[] {
  const playing = (person: CallPersonInput) => person.userId !== undefined && !!inActivity?.includes(person.userId);
  const ordered = inActivity?.length
    ? [...people.filter(playing), ...people.filter((person) => !playing(person))]
    : people;
  return ordered.map((person) => {
    const user = person.userId === undefined ? undefined : userOf(person.userId);
    const shape =
      user?.avatarShape && Object.hasOwn(AVATAR_SHAPE_PATHS, user.avatarShape) ? user.avatarShape : "circle";
    return {
      id: personId(person.identity),
      name: person.name,
      self: person.isLocal,
      shape,
      picture: stillOf(user?.icon ?? null),
    };
  });
}

/** whether two rosters list the same people, the same way: a new one that is the same is not reported again */
export function sameRoster(a: readonly RosterPerson[], b: readonly RosterPerson[]): boolean {
  return (
    a.length === b.length &&
    a.every((person, index) => {
      const other = b[index];
      return (
        person.id === other.id &&
        person.name === other.name &&
        person.self === other.self &&
        person.shape === other.shape &&
        person.picture === other.picture
      );
    })
  );
}

/**
 * Who is talking: the ids of the people whose speaking ring is lit, as the
 * call has it (hooks/useCallPeople), in the roster's order. None while the
 * roster is empty.
 */
export function speakingIds(roster: readonly RosterPerson[], people: readonly CallPersonInput[]): readonly string[] {
  if (!roster.length) return NOBODY;
  const talking = new Set<string>();
  for (const person of people) if (person.speaking) talking.add(personId(person.identity));
  if (!talking.size) return NOBODY;
  return roster.filter((person) => talking.has(person.id)).map((person) => person.id);
}

/** the `people` message's list: the roster, each with their picture once it has been made */
export function listedPeople(
  roster: readonly RosterPerson[],
  avatarOf: (picture: string, shape: IAvatarShape) => string | null,
): LocalControlPerson[] {
  return roster.map(({ id, name, self, shape, picture }) => ({
    id,
    name,
    self,
    shape,
    avatar: picture ? avatarOf(picture, shape) : null,
  }));
}

/**
 * The pictures local control sends, each made once for each picture and
 * shape (`make`, lib/avatarStill), a few at a time, and kept for as long as
 * someone in the call has it. Until it is made, and when it cannot be, there
 * is none (null), and one that could not be made is not tried again while it
 * stays wanted. `onChange` says that pictures were made, once for those made
 * close together, so the people are sent again once and not once for each.
 */
export class AvatarStills {
  private readonly make: (picture: string, shape: IAvatarShape, signal: AbortSignal) => Promise<string | null>;
  private readonly onChange: () => void;
  private readonly atOnce: number;
  private readonly settleMs: number;
  private readonly clock: LoadClock;

  /** made, or found not to be makeable (null), by `key` */
  private readonly made = new Map<string, string | null>();
  private readonly waiting = new Map<string, { picture: string; shape: IAvatarShape }>();
  private readonly running = new Map<string, AbortController>();
  private wanted = new Set<string>();
  private cancelChange: (() => void) | null = null;
  private stopped = false;

  constructor(options: {
    make: (picture: string, shape: IAvatarShape, signal: AbortSignal) => Promise<string | null>;
    onChange: () => void;
    /** how many are made together */
    atOnce?: number;
    /** how long after one is made the others made meanwhile are waited for */
    settleMs?: number;
    clock?: LoadClock;
  }) {
    this.make = options.make;
    this.onChange = options.onChange;
    this.atOnce = options.atOnce ?? 2;
    this.settleMs = options.settleMs ?? 100;
    this.clock = options.clock ?? systemClock;
  }

  /** the picture, made: null while it is being made, or when it could not be */
  get(picture: string, shape: IAvatarShape): string | null {
    return this.made.get(stillKey(picture, shape)) ?? null;
  }

  /** the pictures wanted now: any not made yet are made, and the rest forgotten */
  keep(pictures: readonly { picture: string; shape: IAvatarShape }[]): void {
    if (this.stopped) return;
    this.wanted = new Set(pictures.map(({ picture, shape }) => stillKey(picture, shape)));
    for (const key of [...this.made.keys()]) if (!this.wanted.has(key)) this.made.delete(key);
    for (const key of [...this.waiting.keys()]) if (!this.wanted.has(key)) this.waiting.delete(key);
    for (const [key, controller] of [...this.running]) {
      if (this.wanted.has(key)) continue;
      controller.abort();
      this.running.delete(key);
    }
    for (const { picture, shape } of pictures) {
      const key = stillKey(picture, shape);
      if (!this.made.has(key) && !this.running.has(key)) this.waiting.set(key, { picture, shape });
    }
    this.pump();
  }

  /** nothing more is made, and nothing more is heard of what was being made */
  stop(): void {
    this.stopped = true;
    this.waiting.clear();
    this.running.forEach((controller) => controller.abort());
    this.running.clear();
    this.made.clear();
    this.cancelChange?.();
    this.cancelChange = null;
  }

  private pump(): void {
    while (!this.stopped && this.running.size < this.atOnce && this.waiting.size > 0) {
      const [key, { picture, shape }] = this.waiting.entries().next().value!;
      this.waiting.delete(key);
      const controller = new AbortController();
      this.running.set(key, controller);
      void Promise.resolve()
        .then(() => this.make(picture, shape, controller.signal))
        .catch(() => null)
        .then((avatar) => {
          // forgotten meanwhile: no longer wanted, or stopped
          if (this.running.get(key) !== controller) return;
          this.running.delete(key);
          this.made.set(key, avatar);
          if (avatar !== null) this.changed();
          this.pump();
        });
    }
  }

  private changed(): void {
    this.cancelChange ??= this.clock.later(() => {
      this.cancelChange = null;
      if (!this.stopped) this.onChange();
    }, this.settleMs);
  }
}

const stillKey = (picture: string, shape: IAvatarShape) => `${shape}\n${picture}`;

// ---- the lists ----

interface ListedServer {
  id: number;
  name: string;
}

export interface VoiceChannelList extends ListedServer {
  channels: { id: number; name: string; category: string | null }[];
}

/**
 * The voice channels a client may ask to join: under every server, in the
 * app's order, its voice channels in the sidebar's order with each one's
 * category. Left out are channels this user may not connect to, and 18+
 * channels unless they chose to skip that warning, since the app itself joins
 * neither on a click. A server whose channels are not held yet is listed with
 * none.
 */
export function voiceChannelList(
  servers: readonly ListedServer[],
  layoutOf: (serverId: number) => { channels: readonly IChannel[]; categories: readonly IChannelCategory[] },
  mayConnect: (channel: IChannel) => boolean,
  alwaysShowNsfw: boolean,
): VoiceChannelList[] {
  return servers.map((server) => {
    const { channels, categories } = layoutOf(server.id);
    return {
      id: server.id,
      name: server.name,
      channels: arrangeServerChannels(channels, categories).flatMap((section) =>
        section.channels
          .filter(
            (channel) =>
              channel.type === ChannelType.SERVER_VOICE &&
              !!channel.name &&
              (!channel.isNsfw || alwaysShowNsfw) &&
              mayConnect(channel),
          )
          .map((channel) => ({ id: channel.id, name: channel.name!, category: section.category?.name ?? null })),
      ),
    };
  });
}

export interface SoundList extends ListedServer {
  sounds: { id: number; name: string; emoji: string | null; category: string | null }[];
}

/** a server's soundboard as its store holds it; nothing of it while it is still loading */
export interface HeldSoundboard {
  sounds: readonly ISoundboardSound[] | null;
  categories: readonly ISoundboardCategory[];
  uncategorizedPosition?: number;
}

/**
 * The sounds a client may ask to play: under every server, in the app's
 * order, its sounds as the soundboard lists them with nothing searched for
 * (by category, in this user's chosen sort), each with its category's name,
 * or null for Uncategorized. A server whose sounds are not held yet is listed
 * with none, and listed again once they arrive.
 *
 * A sound keeps the id it has in its server. That id is its own only there (a
 * server federated from another instance keeps that instance's ids, which may
 * be another server's too), so a client names a sound by its server and its
 * id together, and nothing here looks one up by its id alone.
 *
 * An emoji is given only when a client can draw it: one of the instance's own
 * (`custom:<id>`) is a picture only the app has.
 */
export function soundList(
  servers: readonly ListedServer[],
  soundboardOf: (serverId: number) => HeldSoundboard | undefined,
  sort: "name" | "newest",
): SoundList[] {
  return servers.map((server) => {
    const held = soundboardOf(server.id);
    const groups = groupSoundboardSounds(held?.sounds ?? [], held?.categories ?? [], {
      uncategorizedPosition: held?.uncategorizedPosition,
      sort,
    });
    return {
      id: server.id,
      name: server.name,
      sounds: groups.flatMap((group) =>
        group.sounds.map((sound) => ({
          id: sound.id,
          name: sound.name,
          emoji: sound.emoji && !sound.emoji.startsWith("custom:") ? sound.emoji : null,
          category: group.id === null ? null : group.name,
        })),
      ),
    };
  });
}

// ---- commands ----

export type CommandError =
  | "not_ready"
  | "not_in_call"
  | "wrong_input_mode"
  | "unknown_channel"
  | "unknown_sound"
  | "wrong_server"
  | "forbidden"
  | "failed";

export type CommandAnswer = { ok: true } | { ok: false; error: CommandError; message: string };

export const ACCEPTED: CommandAnswer = Object.freeze({ ok: true });
export const refuse = (error: CommandError, message: string): CommandAnswer => ({ ok: false, error, message });

/**
 * What a switch command leaves to do. The app's own controls are toggles, so
 * an explicit value is compared with how things stand as the command runs:
 * null when it already holds, and nothing is to be done.
 */
export function switchTo(value: boolean | "toggle", current: boolean): boolean | null {
  const wanted = value === "toggle" ? !current : value;
  return wanted === current ? null : wanted;
}

/**
 * Why a sound may not be played now, in the protocol's order: no connected
 * call, a server and sound that are not listed together, a call in another
 * server (a private call is in none), then a channel where this user may not
 * use the soundboard. Null when the app's own soundboard would play it.
 */
export function refusePlaySound(
  call: { connected: boolean; serverId: number | null; soundboardUsable: boolean },
  sound: { serverId: number; listed: boolean },
): CommandAnswer | null {
  if (!call.connected) return refuse("not_in_call", "Not connected to a call");
  if (!sound.listed) return refuse("unknown_sound", "No such sound in that server");
  if (call.serverId !== sound.serverId) return refuse("wrong_server", "The call is in another server");
  if (!call.soundboardUsable) return refuse("forbidden", "The soundboard cannot be used in this channel");
  return null;
}

/**
 * The sound a client named, as its server's soundboard holds it: looked up in
 * that server's own list, and only if the server is one of this user's. Null
 * when the two are not listed together.
 */
export function findListedSound(
  servers: readonly ListedServer[],
  soundboardOf: (serverId: number) => HeldSoundboard | undefined,
  serverId: number,
  soundId: number,
): ISoundboardSound | null {
  if (!servers.some((server) => server.id === serverId)) return null;
  return soundboardOf(serverId)?.sounds?.find((sound) => sound.id === soundId) ?? null;
}

// ---- loading what the lists need ----

/** how long a load that failed waits before it is tried again: 30 seconds, doubling to half an hour */
export function retryDelay(failures: number): number {
  return Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, failures - 1));
}

interface LoadClock {
  now(): number;
  /** run later; returns how to cancel */
  later(run: () => void, ms: number): () => void;
}

const systemClock: LoadClock = {
  now: () => Date.now(),
  later: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * Loads the lists of servers that are not open, a little at a time. The lists
 * local control gives cover every server this user is in, where the app
 * itself reads a server's channels and sounds only when it shows them, so an
 * account in many servers would otherwise ask for all of them at once, on
 * top of the app's own requests and against the same allowance.
 *
 * A few run together; the first so many start straight away and the rest are
 * spaced out. One that fails waits before it is tried again, longer each
 * time (`retryDelay`), and `onRetry` says when one may be asked for again.
 * Asking for something already waiting, running or backing off changes
 * nothing, so everything still needed can be asked for whenever anything changes.
 */
export class PacedLoads {
  private readonly atOnce: number;
  private readonly burst: number;
  private readonly everyMs: number;
  private readonly clock: LoadClock;
  private readonly onRetry: () => void;

  private readonly waiting = new Map<string, () => Promise<unknown>>();
  private readonly running = new Set<string>();
  private readonly failed = new Map<string, { failures: number; until: number; cancel: () => void }>();
  private allowance: number;
  private refilledAt: number;
  private cancelRefill: (() => void) | null = null;
  private stopped = false;

  constructor(options: {
    /** how many run together */
    atOnce: number;
    /** how many may start without waiting */
    burst: number;
    /** after those, one more may start every so often */
    everyMs: number;
    onRetry?: () => void;
    clock?: LoadClock;
  }) {
    this.atOnce = options.atOnce;
    this.burst = options.burst;
    this.everyMs = options.everyMs;
    this.clock = options.clock ?? systemClock;
    this.onRetry = options.onRetry ?? (() => {});
    this.allowance = options.burst;
    this.refilledAt = this.clock.now();
  }

  /** load this, unless it is already waiting, running, or backing off after a failure */
  want(key: string, load: () => Promise<unknown>): void {
    if (this.stopped || this.waiting.has(key) || this.running.has(key)) return;
    const failure = this.failed.get(key);
    if (failure && failure.until > this.clock.now()) return;
    this.waiting.set(key, load);
    this.pump();
  }

  /** nothing more starts, and nothing more is heard from what is running */
  stop(): void {
    this.stopped = true;
    this.waiting.clear();
    this.cancelRefill?.();
    this.failed.forEach((failure) => failure.cancel());
    this.failed.clear();
  }

  private pump(): void {
    while (!this.stopped && this.running.size < this.atOnce && this.waiting.size > 0) {
      const now = this.clock.now();
      this.allowance = Math.min(this.burst, this.allowance + (now - this.refilledAt) / this.everyMs);
      this.refilledAt = now;
      if (this.allowance < 1) {
        this.cancelRefill ??= this.clock.later(
          () => {
            this.cancelRefill = null;
            this.pump();
          },
          Math.ceil((1 - this.allowance) * this.everyMs),
        );
        return;
      }
      this.allowance -= 1;
      const [key, load] = this.waiting.entries().next().value!;
      this.waiting.delete(key);
      this.running.add(key);
      void Promise.resolve()
        .then(load)
        .then(
          () => this.settle(key, true),
          () => this.settle(key, false),
        );
    }
  }

  private settle(key: string, loaded: boolean): void {
    this.running.delete(key);
    if (this.stopped) return;
    this.failed.get(key)?.cancel();
    if (loaded) {
      this.failed.delete(key);
    } else {
      const failures = (this.failed.get(key)?.failures ?? 0) + 1;
      const wait = retryDelay(failures);
      this.failed.set(key, {
        failures,
        until: this.clock.now() + wait,
        cancel: this.clock.later(() => this.onRetry(), wait),
      });
    }
    this.pump();
  }
}
