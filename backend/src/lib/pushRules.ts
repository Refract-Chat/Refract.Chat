import {
  isMentionFor,
  shouldNotifyForServerMessage,
  type IChannelNotificationSetting,
  type IMessage,
  type IPushPreferences,
  type IServerNotificationSetting,
} from "@refract-chat/sdk";

type MentionFields = Pick<
  IMessage,
  "mentionUserIds" | "mentionDirectUserIds" | "mentionRoleUserIds" | "mentionEveryone"
>;

/** Everything about one person that decides whether a push goes to their phones. */
export interface IPushRecipient {
  userId: number;
  preferences: IPushPreferences;
  /** The status they chose (`chosenStatus`). */
  status: string | null;
  /** When they last touched any client they have connected; undefined with none connected. */
  lastActiveAt?: number;
}

export interface IMessagePushRecipient extends IPushRecipient {
  /** They muted the sender, or one of them blocked the other. */
  mutedSender: boolean;
  blocked: boolean;
  /** They had read past this message on another device by the time it was looked at. */
  alreadyRead: boolean;
  /** Their settings for the message's server and channel; null or absent are the defaults. */
  server?: IServerNotificationSetting | null;
  channel?: IChannelNotificationSetting | null;
}

/**
 * Away: no client of theirs touched within their chosen minutes, or none
 * connected. Someone at their desk sees it there; their phone is for when they
 * are not.
 */
export function isAwayForPush(recipient: IPushRecipient, now = Date.now()): boolean {
  const minutes = recipient.preferences.afterIdleMinutes;
  if (minutes === 0 || recipient.lastActiveAt === undefined) return true;
  return now - recipient.lastActiveAt >= minutes * 60_000;
}

/** What holds back every push, whatever it is about. */
function mayPush(recipient: IPushRecipient, now: number): boolean {
  return recipient.preferences.enabled && recipient.status !== "dnd" && isAwayForPush(recipient, now);
}

/**
 * Whether a message is pushed to someone, and as what.
 *
 * The rules a client uses for its own notifications apply first: not from
 * someone muted or blocked, for them if it mentions anyone, and through the
 * server's and channel's settings. Then their push preferences: direct
 * messages, and server messages that mention them (or all of them, when they
 * asked for that).
 */
export function messagePushKind(
  message: MentionFields & { serverId: number | null },
  recipient: IMessagePushRecipient,
  now = Date.now(),
): "message" | "mention" | null {
  if (recipient.mutedSender || recipient.blocked || recipient.alreadyRead || !mayPush(recipient, now)) return null;

  if (message.serverId == null) {
    // a message that mentions people concerns only them, as for unread counts
    if (Array.isArray(message.mentionUserIds) && !message.mentionUserIds.includes(recipient.userId)) return null;
    return recipient.preferences.directMessages ? "message" : null;
  }

  if (!shouldNotifyForServerMessage(message, recipient.userId, recipient.server, recipient.channel, now)) return null;
  if (recipient.preferences.serverMessages === "none") return null;
  if (isMentionFor(message, recipient.userId, recipient.server)) return "mention";
  return recipient.preferences.serverMessages === "all" ? "message" : null;
}

/**
 * Whether an event invitation or reminder is pushed to someone. The caller
 * has already asked whether the event may alert them at all (their server's
 * settings, muted people: `calendarAlertsAllowed`); this is the phone's part.
 */
export function eventPushAllowed(recipient: IPushRecipient, now = Date.now()): boolean {
  return recipient.preferences.events && mayPush(recipient, now);
}

/** Whether an incoming call is pushed to someone. */
export function callPushAllowed(recipient: IPushRecipient, now = Date.now()): boolean {
  const { preferences, status } = recipient;
  return (
    preferences.enabled &&
    preferences.calls &&
    status !== "dnd" &&
    (preferences.ringAllDevices || isAwayForPush(recipient, now))
  );
}
