// When the app's sounds play, kept free of native imports so the rules can be checked in Node; appAudio plays them.
import {
  isMentionFor,
  shouldNotifyForServerMessage,
  soundVolumePercent,
  type IChannelNotificationSetting,
  type IMessage,
  type IServerNotificationSetting,
  type IPushServerMessages,
} from "@refract-chat/sdk";

/** the web's app sounds (frontend/src/lib/audio.ts), by the same names */
export type AppSound =
  | "achievement"
  | "call"
  | "ringback"
  | "pushToTalkPress"
  | "pushToTalkRelease"
  | "danger"
  | "activityStart"
  | "activityStop"
  | "activityJoin"
  | "activityLeave"
  | "streamJoin"
  | "streamLeave"
  | "streamStart"
  | "streamStop"
  | "voiceJoin"
  | "voiceLeave";

/** the saved notification volume (0-100, full when unset, as on the web) as the player's 0-1 */
export function notificationVolume(value: unknown): number {
  return soundVolumePercent(value) / 100;
}

/** who else is in a call, and who is sharing a screen */
export interface CallSoundState {
  others: ReadonlySet<string>;
  sharing: ReadonlySet<string>;
  entranceSounds: ReadonlySet<string>;
}

export function callSoundState(
  participants: readonly { identity: string; isLocal: boolean; screen: unknown; hasEntranceSound?: boolean }[],
): CallSoundState {
  return {
    others: new Set(participants.filter((participant) => !participant.isLocal).map(({ identity }) => identity)),
    sharing: new Set(participants.filter((participant) => participant.screen).map(({ identity }) => identity)),
    entranceSounds: new Set(
      participants.filter((participant) => participant.hasEntranceSound).map(({ identity }) => identity),
    ),
  };
}

const added = (next: ReadonlySet<string>, previous: ReadonlySet<string>) =>
  [...next].some((value) => !previous.has(value));

/** what the web's AudioEventsBridge plays for a change in the call: once per kind, however many changed */
export function callSoundsBetween(previous: CallSoundState, next: CallSoundState): AppSound[] {
  const sounds: AppSound[] = [];
  if (added(next.others, previous.others)) sounds.push("voiceJoin");
  if (added(previous.others, next.others)) sounds.push("voiceLeave");
  if (added(next.sharing, previous.sharing)) sounds.push("streamStart");
  if (added(previous.sharing, next.sharing)) sounds.push("streamStop");
  return sounds;
}

export interface MessageSoundContext {
  userId: number;
  /** the server the message was posted in, null for a conversation */
  serverId: number | null;
  authorMuted: boolean;
  server?: IServerNotificationSetting | null;
  channel?: IChannelNotificationSetting | null;
  /** The account's server-message choice applies while the phone is open too. */
  serverMessages: IPushServerMessages;
  /** the conversation is open in front of the user */
  onScreen: boolean;
}

/** whether a new message chimes, as the web's shouldNotifyForMessage and isConversationInView decide */
export function shouldChimeForMessage(
  message: Pick<
    IMessage,
    | "createdBy"
    | "author"
    | "systemType"
    | "mentionUserIds"
    | "mentionDirectUserIds"
    | "mentionRoleUserIds"
    | "mentionEveryone"
  >,
  context: MessageSoundContext,
): boolean {
  if (message.systemType === "calendar_event_reminder") return false;
  const authorId = Number(message.createdBy ?? message.author?.id);
  const welcomeEvent =
    message.systemType === "member_joined" &&
    message.createdBy === null &&
    message.author == null &&
    context.serverId !== null;
  if (
    (!welcomeEvent && !Number.isFinite(authorId)) ||
    authorId === context.userId ||
    context.authorMuted ||
    context.onScreen
  )
    return false;
  // a message that mentions people concerns only them
  if (Array.isArray(message.mentionUserIds) && !message.mentionUserIds.includes(context.userId)) return false;
  if (context.serverId === null) return true;
  if (context.serverMessages === "none") return false;
  if (context.serverMessages === "mentions" && !isMentionFor(message, context.userId, context.server)) return false;
  return shouldNotifyForServerMessage(message, context.userId, context.server, context.channel);
}
