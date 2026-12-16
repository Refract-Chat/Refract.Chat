/**
 * Local control: other programs on this computer running the call.
 *
 * With Stream Deck Control switched on, the main process listens on 127.0.0.1
 * for programs such as a Stream Deck plugin, which then do what the call bar
 * does: mute, deafen, camera, stream, soundboard, join and leave, and open the
 * newest unread conversation, and show who in the call is talking.
 * website/src/docs/extend/local-control.md is the contract;
 * this file is the app's side of it, and localControlHost.ts the socket.
 *
 * Nothing here is trusted. A client is checked before the page hears of it:
 * its token, then every command's name and parameters. The page is checked
 * too: what it reports is rebuilt field by field and clipped to the protocol's
 * limits before a client sees it, so a page that has gone wrong cannot send a
 * client anything but the protocol's own shapes. The token never reaches the
 * page, and the page never reaches the socket.
 *
 * Kept free of Electron and the socket library so it can be tested on its own.
 */

import { createHash, timingSafeEqual } from "crypto";
import path from "path";

/** the protocol version this app speaks */
export const LOCAL_CONTROL_VERSION = 1;

export const MAX_CLIENTS = 8;
/** connections that have not said hello yet; each has five seconds, so a flood of them cannot pile up */
export const MAX_UNGREETED = 16;
export const MAX_MESSAGE_BYTES = 64 * 1024;
export const HELLO_TIMEOUT_MS = 5000;
export const PING_INTERVAL_MS = 15000;
export const COMMAND_TIMEOUT_MS = 5000;

export const MAX_NAME_LENGTH = 100;
export const MAX_EMOJI_LENGTH = 32;
export const MAX_RESULT_MESSAGE_LENGTH = 200;
export const MAX_SERVERS = 200;
export const MAX_CHANNELS_PER_SERVER = 500;
export const MAX_SOUNDS_PER_SERVER = 200;
export const MAX_PEOPLE = 100;
export const MAX_PERSON_ID_LENGTH = 64;
export const MAX_AVATAR_LENGTH = 65536;

export const CLOSE_GOING_AWAY = 1001;
/** not in the protocol's table: a client that said hello just as the last place was taken */
export const CLOSE_TRY_AGAIN_LATER = 1013;
export const CLOSE_BAD_REQUEST = 4400;
export const CLOSE_UNAUTHORIZED = 4401;

// ---- the discovery file ----

/**
 * Where a client looks for the app: in its profile folder (`app.getPath("userData")`),
 * which main.ts fixes to `@refract-chat/electron` for every build. The path is the
 * protocol's: move it only together with the plugin.
 */
export function discoveryFilePath(userData: string, join: (...parts: string[]) => string = path.join): string {
  return join(userData, "local-control.json");
}

/** the whole file: being able to read it is what authorises a client */
export function discoveryFileContents(port: number, token: string, pid: number): string {
  return JSON.stringify({ version: LOCAL_CONTROL_VERSION, port, token, pid });
}

/**
 * Whether the discovery file is this process's own. A development run and an
 * installed build share the path and the last to start owns the file, so one
 * of them stopping must not take away the other's.
 */
export function ownsDiscoveryFile(text: string | null, pid: number): boolean {
  if (!text) return false;
  try {
    const file: unknown = JSON.parse(text);
    return !!file && typeof file === "object" && (file as { pid?: unknown }).pid === pid;
  } catch {
    return false;
  }
}

// ---- the token ----

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

/** a fresh token: 32 random bytes as base64url, 43 characters */
export function createToken(random: (bytes: number) => Buffer): string {
  return random(32).toString("base64url");
}

/**
 * Whether a client presented the token, in time that does not depend on how
 * much of it was right. Both are hashed first, so neither a wrong length nor
 * a near miss can be told apart from any other wrong token.
 */
export function tokenMatches(given: unknown, token: string): boolean {
  if (typeof given !== "string" || !TOKEN_PATTERN.test(token)) return false;
  const digest = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(digest(given), digest(token));
}

// ---- hello ----

export type HelloOutcome =
  | { accepted: true; client: string }
  | { accepted: false; code: typeof CLOSE_BAD_REQUEST | typeof CLOSE_UNAUTHORIZED; reason: string };

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function parseObject(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    return record(JSON.parse(text));
  } catch {
    return null;
  }
}

/** what a client calls itself, for the log alone: short, and nothing that could forge a log line */
function clientLabel(value: unknown): string {
  const client = record(value);
  const part = (text: unknown) => (typeof text === "string" ? text.replace(/[^\x20-\x7e]/g, "").slice(0, 40) : "");
  return [part(client?.name) || "unnamed", part(client?.version)].filter(Boolean).join(" ");
}

/**
 * A connection's first message, which must be its hello (`text` is null for a
 * binary message). In the protocol's order: a message that is no hello at all,
 * a version this app does not speak, then the token.
 */
export function checkHello(text: string | null, token: string): HelloOutcome {
  const message = parseObject(text);
  if (!message || message.type !== "hello" || typeof message.token !== "string") {
    return { accepted: false, code: CLOSE_BAD_REQUEST, reason: "bad request" };
  }
  if (message.version !== LOCAL_CONTROL_VERSION) {
    return { accepted: false, code: CLOSE_BAD_REQUEST, reason: "unsupported version" };
  }
  if (!tokenMatches(message.token, token)) {
    return { accepted: false, code: CLOSE_UNAUTHORIZED, reason: "unauthorized" };
  }
  return { accepted: true, client: clientLabel(message.client) };
}

export function readyMessage(appVersion: string) {
  return { type: "ready", version: LOCAL_CONTROL_VERSION, app: { name: "Refract.Chat", version: appVersion } };
}

// ---- commands ----

export type LocalControlError =
  | "unknown_action"
  | "invalid_request"
  | "not_ready"
  | "not_in_call"
  | "wrong_input_mode"
  | "unknown_channel"
  | "unknown_sound"
  | "wrong_server"
  | "forbidden"
  | "failed"
  | "timeout";

export type CommandResult = { ok: true } | { ok: false; error: LocalControlError; message?: string };

type Switch = boolean | "toggle";

/**
 * A command once checked: only the action and the parameters the protocol
 * gives it. This is all the page is ever told of a client.
 */
export type LocalControlCommand =
  | { action: "joinChannel"; channelId: number }
  | { action: "leaveCall" | "stopSound" | "openNotifications" }
  | { action: "setMute" | "setDeafen" | "setStream" | "setCamera"; value: Switch }
  | { action: "setInputMode"; value: "voiceActivity" | "pushToTalk" | "toggle" }
  | { action: "pushToTalk" | "pushToMute"; pressed: boolean }
  // a sound's id is its own only within its server, so a sound is always named by both
  | { action: "playSound"; serverId: number; soundId: number };

/** an id as the protocol means one: a whole number, zero or more */
const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

const refuse = (error: LocalControlError, message: string): CommandResult => ({ ok: false, error, message });

/** the command, or why it is not one: an action the protocol does not have, then a parameter missing or wrong */
function checkCommand(message: Record<string, unknown>): LocalControlCommand | CommandResult {
  const { action } = message;
  if (typeof action !== "string") return refuse("invalid_request", "action is missing");
  switch (action) {
    case "joinChannel":
      return isId(message.channelId)
        ? { action, channelId: message.channelId }
        : refuse("invalid_request", "channelId must be a whole number");
    case "playSound":
      return isId(message.serverId) && isId(message.soundId)
        ? { action, serverId: message.serverId, soundId: message.soundId }
        : refuse("invalid_request", "serverId and soundId must be whole numbers");
    case "leaveCall":
    case "stopSound":
    case "openNotifications":
      return { action };
    case "setMute":
    case "setDeafen":
    case "setStream":
    case "setCamera":
      return typeof message.value === "boolean" || message.value === "toggle"
        ? { action, value: message.value }
        : refuse("invalid_request", 'value must be true, false or "toggle"');
    case "setInputMode":
      return message.value === "voiceActivity" || message.value === "pushToTalk" || message.value === "toggle"
        ? { action, value: message.value }
        : refuse("invalid_request", 'value must be "voiceActivity", "pushToTalk" or "toggle"');
    case "pushToTalk":
    case "pushToMute":
      return typeof message.pressed === "boolean"
        ? { action, pressed: message.pressed }
        : refuse("invalid_request", "pressed must be true or false");
    default:
      return refuse("unknown_action", "No such action");
  }
}

export type ParsedCommand =
  | { id: number; command: LocalControlCommand }
  | { id: number; refusal: Exclude<CommandResult, { ok: true }> };

/**
 * A message from a client that has said hello (`text` is null for a binary
 * message). Null is a message to ignore: not JSON, not a command, or with no
 * whole-number id to answer it by. Anything else is answered exactly once,
 * here when it is refused for what it is, before the page hears of it.
 */
export function parseCommand(text: string | null): ParsedCommand | null {
  const message = parseObject(text);
  if (!message || message.type !== "command" || !isId(message.id)) return null;
  const checked = checkCommand(message);
  if ("action" in checked) return { id: message.id, command: checked };
  return checked.ok ? null : { id: message.id, refusal: checked };
}

/** keep text within a length without cutting a character in half */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

export function resultMessage(id: number, result: CommandResult) {
  if (result.ok) return { type: "result", id, ok: true };
  const message = result.message ? { message: clip(result.message, MAX_RESULT_MESSAGE_LENGTH) } : {};
  return { type: "result", id, ok: false, error: result.error, ...message };
}

/** the refusals a page may give; the rest are the main process's own to give */
const PAGE_ERRORS = new Set<LocalControlError>([
  "not_ready",
  "not_in_call",
  "wrong_input_mode",
  "unknown_channel",
  "unknown_sound",
  "wrong_server",
  "forbidden",
  "failed",
]);

/**
 * The page's answer to a command it was handed, by the number it was handed
 * with. Null when it is no answer at all; a refusal the page has no business
 * giving, or none that makes sense, reaches the client as "failed".
 */
export function checkPageResult(value: unknown): { requestId: number; result: CommandResult } | null {
  const answer = record(value);
  if (!answer || !isId(answer.requestId)) return null;
  if (answer.ok === true) return { requestId: answer.requestId, result: { ok: true } };
  const error = PAGE_ERRORS.has(answer.error as LocalControlError) ? (answer.error as LocalControlError) : "failed";
  const message = typeof answer.message === "string" && answer.message ? { message: answer.message } : {};
  return { requestId: answer.requestId, result: { ok: false, error, ...message } };
}

// ---- what the page reports ----

export interface LocalControlCall {
  channelId: number;
  channelName: string;
  serverId: number | null;
  serverName: string | null;
  status: "connecting" | "connected" | "reconnecting";
}

export interface LocalControlState {
  signedIn: boolean;
  call: LocalControlCall | null;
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
  /** the people (`checkPeople`) the call shows as talking right now, by their ids */
  speaking: readonly string[];
}

/** the state while nobody is signed in, the page is loading, or the window is closed: exactly this */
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
  speaking: Object.freeze([]),
});

/** a name of 1 to 100 characters, or null when it is not one */
function checkName(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? clip(value, MAX_NAME_LENGTH) : null;
}

/** a count as the badge shows it: a whole number, zero or more */
function checkCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
}

function checkCall(value: unknown): LocalControlCall | null {
  const call = record(value);
  if (!call || !isId(call.channelId)) return null;
  const channelName = checkName(call.channelName);
  const { status } = call;
  if (!channelName || (status !== "connecting" && status !== "connected" && status !== "reconnecting")) return null;
  // a private call has no server, and so no server's name
  const serverId = isId(call.serverId) ? call.serverId : null;
  return {
    channelId: call.channelId,
    channelName,
    serverId,
    serverName: serverId === null ? null : checkName(call.serverName),
    status,
  };
}

/**
 * The state as the page reported it, rebuilt from checked fields. Anything
 * that is not the page saying someone is signed in is the signed-out state,
 * whole. A soundboard is kept only in the shape the protocol gives it: in a
 * connected call, naming that call's server. A hold is only ever in effect in
 * a connected call, in the input mode it belongs to, and so is anyone talking.
 */
export function checkState(value: unknown): LocalControlState {
  const state = record(value);
  if (!state || state.signedIn !== true) return SIGNED_OUT_STATE;
  const call = checkCall(state.call);
  const connected = call?.status === "connected";
  const inputMode = state.inputMode === "pushToTalk" ? "pushToTalk" : "voiceActivity";
  const soundboard = record(state.soundboard);
  return {
    signedIn: true,
    call,
    muted: state.muted === true,
    deafened: state.deafened === true,
    streaming: state.streaming === true,
    camera: state.camera === true,
    inputMode,
    pushToTalkActive: connected && inputMode === "pushToTalk" && state.pushToTalkActive === true,
    pushToMuteActive: connected && inputMode === "voiceActivity" && state.pushToMuteActive === true,
    soundboard:
      connected && soundboard && isId(soundboard.serverId) && soundboard.serverId === call.serverId
        ? {
            serverId: soundboard.serverId,
            playingSoundId: isId(soundboard.playingSoundId) ? soundboard.playingSoundId : null,
          }
        : null,
    unread: checkCount(state.unread),
    mentions: checkCount(state.mentions),
    speaking: connected ? checkSpeaking(state.speaking) : SIGNED_OUT_STATE.speaking,
  };
}

/** an id that could name one of `people`: text of 1 to 64 characters */
const isPersonId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_PERSON_ID_LENGTH;

/**
 * Who is talking, as ids: each once, at most so many. Which of them are in the
 * `people` a client was last sent is the host's to say (localControlHost.ts),
 * since it alone knows what each client was sent.
 */
function checkSpeaking(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  for (const id of value) {
    if (ids.size >= MAX_PEOPLE) break;
    if (isPersonId(id)) ids.add(id);
  }
  return [...ids];
}

export interface LocalControlChannel {
  id: number;
  name: string;
  category: string | null;
}

export interface LocalControlSound {
  id: number;
  name: string;
  emoji: string | null;
  category: string | null;
}

export interface LocalControlServer<Item> {
  id: number;
  name: string;
  items: Item[];
}

/**
 * The servers of a list, each with its items: at most so many of each, every
 * one with an id and a name, and no server given twice. A command names an
 * item by what the list says of it, so no item is given twice either: among
 * all the servers when its id alone names it (`ownId`, a channel), and within
 * its server when its server's id goes with it (a sound, whose id another
 * server's sound may share).
 */
function checkServers<Item extends { id: number }>(
  value: unknown,
  itemsKey: string,
  maxItems: number,
  ownId: boolean,
  checkItem: (item: Record<string, unknown>, id: number, name: string) => Item,
): LocalControlServer<Item>[] {
  if (!Array.isArray(value)) return [];
  const servers: LocalControlServer<Item>[] = [];
  const serverIds = new Set<number>();
  let itemIds = new Set<number>();
  for (const entry of value) {
    if (servers.length >= MAX_SERVERS) break;
    const server = record(entry);
    const name = checkName(server?.name);
    if (!server || !isId(server.id) || !name || serverIds.has(server.id)) continue;
    serverIds.add(server.id);
    if (!ownId) itemIds = new Set<number>();
    const items: Item[] = [];
    for (const each of Array.isArray(server[itemsKey]) ? (server[itemsKey] as unknown[]) : []) {
      if (items.length >= maxItems) break;
      const item = record(each);
      const itemName = checkName(item?.name);
      if (!item || !isId(item.id) || !itemName || itemIds.has(item.id)) continue;
      itemIds.add(item.id);
      items.push(checkItem(item, item.id, itemName));
    }
    servers.push({ id: server.id, name, items });
  }
  return servers;
}

/** the voice channels the page reported, as the `channels` message carries them */
export function checkChannels(value: unknown) {
  return checkServers<LocalControlChannel>(value, "channels", MAX_CHANNELS_PER_SERVER, true, (channel, id, name) => ({
    id,
    name,
    category: checkName(channel.category),
  })).map(({ id, name, items }) => ({ id, name, channels: items }));
}

/**
 * The soundboard sounds the page reported, as the `sounds` message carries
 * them, each under its server with the id it has there. An emoji is one a
 * client can draw or none: never one of the instance's own (`custom:<id>`),
 * which only the app can.
 */
export function checkSounds(value: unknown) {
  return checkServers<LocalControlSound>(value, "sounds", MAX_SOUNDS_PER_SERVER, false, (sound, id, name) => {
    const emoji = typeof sound.emoji === "string" && !sound.emoji.startsWith("custom:") ? sound.emoji : "";
    return {
      id,
      name,
      emoji: emoji ? clip(emoji, MAX_EMOJI_LENGTH) || null : null,
      category: checkName(sound.category),
    };
  }).map(({ id, name, items }) => ({ id, name, sounds: items }));
}

/** whether the state is a connected call, the only time anyone is listed in it */
export const inConnectedCall = (state: LocalControlState): boolean =>
  state.signedIn && state.call?.status === "connected";

export const AVATAR_SHAPES = ["circle", "square", "squircle", "hexagon"] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];

export interface LocalControlPerson {
  id: string;
  name: string;
  self: boolean;
  shape: AvatarShape;
  avatar: string | null;
}

/** a picture as the protocol carries one: a PNG, whole, as a data URL. Never a link, or anything else */
const AVATAR_PATTERN = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

function checkAvatar(value: unknown): string | null {
  return typeof value === "string" && value.length <= MAX_AVATAR_LENGTH && AVATAR_PATTERN.test(value) ? value : null;
}

/**
 * The people in the call the page reported, as the `people` message carries
 * them: in a connected call only, at most so many, each with an id no one
 * else listed has and a name. Nothing else of a person is passed on, and a
 * picture only as a PNG of its own, so a client never has to fetch anything.
 * Only one of them is this user.
 */
export function checkPeople(value: unknown, state: LocalControlState): LocalControlPerson[] {
  if (!inConnectedCall(state) || !Array.isArray(value)) return [];
  const people: LocalControlPerson[] = [];
  const ids = new Set<string>();
  let self = false;
  for (const entry of value) {
    if (people.length >= MAX_PEOPLE) break;
    const person = record(entry);
    const name = checkName(person?.name);
    if (!person || !isPersonId(person.id) || ids.has(person.id) || !name) continue;
    ids.add(person.id);
    // this user, and nobody else: the first the page names
    const isSelf: boolean = !self && person.self === true;
    self ||= isSelf;
    people.push({
      id: person.id,
      name,
      self: isSelf,
      shape: AVATAR_SHAPES.includes(person.shape as AvatarShape) ? (person.shape as AvatarShape) : "circle",
      avatar: checkAvatar(person.avatar),
    });
  }
  return people;
}

// ---- holds ----

export type HoldKind = "talk" | "mute";
export type Holds = Record<HoldKind, boolean>;

const NO_HOLDS: Holds = { talk: false, mute: false };

/** the hold an action takes */
export const holdKind = (action: "pushToTalk" | "pushToMute"): HoldKind => (action === "pushToTalk" ? "talk" : "mute");

/**
 * Which holds the state allows: push to talk and push to mute each belong to
 * one input mode, and to a connected call. Pressing is refused outside them,
 * and a hold taken inside them ends when the state leaves.
 */
export function allowedHolds(state: LocalControlState): Holds {
  const connected = state.signedIn && state.call?.status === "connected";
  return {
    talk: connected && state.inputMode === "pushToTalk",
    mute: connected && state.inputMode === "voiceActivity",
  };
}

/** why a press is refused in this state, or null when the hold may be taken */
export function refusePress(state: LocalControlState, kind: HoldKind): "not_in_call" | "wrong_input_mode" | null {
  if (state.call?.status !== "connected") return "not_in_call";
  return allowedHolds(state)[kind] ? null : "wrong_input_mode";
}

/**
 * Who is holding push to talk and push to mute down. Each connection's holds
 * are kept apart, and the page is told one thing for each kind: whether
 * anyone holds it, sent once per change.
 *
 * A hold must never outlive the finger. Letting go always counts, and a
 * connection that closes, for any reason, lets go of everything it held: a
 * plugin that crashes with a key down must not leave a microphone open.
 */
export class HoldTracker<Client> {
  private readonly holds = new Map<Client, Holds>();
  private sent: Holds = NO_HOLDS;

  constructor(private readonly send: (held: Holds) => void) {}

  /** whether any connection holds each kind */
  get held(): Holds {
    const held = { ...NO_HOLDS };
    for (const holds of this.holds.values()) {
      held.talk ||= holds.talk;
      held.mute ||= holds.mute;
    }
    return held;
  }

  set(client: Client, kind: HoldKind, pressed: boolean): void {
    const holds = this.holds.get(client) ?? NO_HOLDS;
    if (holds[kind] === pressed) return;
    this.holds.set(client, { ...holds, [kind]: pressed });
    this.sync();
  }

  /** the connection closed: whatever it held is let go */
  drop(client: Client): void {
    if (this.holds.delete(client)) this.sync();
  }

  /** the call ended or the input mode changed: holds of a kind no longer allowed end, for everyone */
  limit(allowed: Holds): void {
    for (const [client, holds] of this.holds) {
      this.holds.set(client, { talk: holds.talk && allowed.talk, mute: holds.mute && allowed.mute });
    }
    this.sync();
  }

  /** the page went away, or local control was switched off: nothing is held */
  clear(): void {
    this.holds.clear();
    this.sync();
  }

  private sync(): void {
    const held = this.held;
    if (held.talk === this.sent.talk && held.mute === this.sent.mute) return;
    this.sent = held;
    this.send(held);
  }
}
