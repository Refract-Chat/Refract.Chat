import type {
  IChannel,
  IChannelNotificationSetting,
  IMessage,
  IServerNotificationSetting,
  NotificationLevel,
} from "./types/index.js";

/** The newest conversation carrying the badge the user is about to open. */
export function mostRecentUnreadConversation(
  channels: readonly IChannel[],
  unread: Record<number, number>,
  mentions: Record<number, number> = {},
): IChannel | undefined {
  return channels
    .filter((channel) => !channel.hiddenAt && ((unread[channel.id] ?? 0) > 0 || (mentions[channel.id] ?? 0) > 0))
    .sort(
      (a, b) => (Date.parse(b.lastMessageAt ?? "") || 0) - (Date.parse(a.lastMessageAt ?? "") || 0) || b.id - a.id,
    )[0];
}

type MuteState = Pick<IServerNotificationSetting, "muted" | "mutedUntil">;
type MentionFields = Pick<
  IMessage,
  "mentionUserIds" | "mentionDirectUserIds" | "mentionRoleUserIds" | "mentionEveryone"
>;
type SuppressionSettings = Pick<IServerNotificationSetting, "suppressEveryone" | "suppressRoles">;

/** the longest a timed mute can run: one year */
export const MAX_MUTE_SECONDS = 365 * 24 * 60 * 60;

/**
 * Whether a mute is in force at `now`: muted, and either open-ended or not yet
 * run out. A mute whose end cannot be read stays on, since failing loud is the
 * worse surprise for someone who asked for quiet.
 */
export function isMuteActive(setting: MuteState | null | undefined, now = Date.now()): boolean {
  if (!setting?.muted) return false;
  if (!setting.mutedUntil) return true;
  const until = Date.parse(setting.mutedUntil);
  return !Number.isFinite(until) || until > now;
}

/** a channel is muted when it or its server is */
export function isChannelMuted(
  server: MuteState | null | undefined,
  channel: MuteState | null | undefined,
  now = Date.now(),
): boolean {
  return isMuteActive(server, now) || isMuteActive(channel, now);
}

/**
 * Whether a message counts as mentioning this user, once their server's
 * settings have had their say.
 *
 * Being named always counts. Being reached through a role or through
 * @everyone/@channel counts unless that kind is suppressed. A message sent
 * before the reasons were recorded counts for everyone in its audience, which
 * is how it was counted when it arrived.
 */
export function isMentionFor(
  message: MentionFields,
  userId: number,
  settings?: Partial<SuppressionSettings> | null,
): boolean {
  if (!Array.isArray(message.mentionUserIds) || !message.mentionUserIds.includes(userId)) return false;
  if (!Array.isArray(message.mentionDirectUserIds)) return true;
  if (message.mentionDirectUserIds.includes(userId)) return true;
  if (!settings?.suppressRoles && message.mentionRoleUserIds?.includes(userId)) return true;
  if (!settings?.suppressEveryone && message.mentionEveryone === true) return true;
  return false;
}

/** Server restrictions take precedence; channels can further reduce notifications. */
export function effectiveNotificationLevel(
  server: Pick<IServerNotificationSetting, "level"> | null | undefined,
  channel: Pick<IChannelNotificationSetting, "level"> | null | undefined,
): NotificationLevel {
  if (server?.level === "nothing" || channel?.level === "nothing") return "nothing";
  if (server?.level === "mentions" || channel?.level === "mentions") return "mentions";
  return "all";
}

/** Whether this channel can raise notifications or mention badges. */
export function areChannelNotificationsEnabled(
  server: IServerNotificationSetting | null | undefined,
  channel: IChannelNotificationSetting | null | undefined,
  now = Date.now(),
): boolean {
  return !isChannelMuted(server, channel, now) && effectiveNotificationLevel(server, channel) !== "nothing";
}

/**
 * Whether a message in a server channel should raise a popup or a desktop
 * notification for this user.
 *
 * A message that mentions people only concerns its audience. Otherwise the
 * level decides, and a mute holds everything back, including mentions. Who sent
 * it, muted people and whether the user is already looking are the caller's
 * to check.
 */
export function shouldNotifyForServerMessage(
  message: MentionFields & Pick<IMessage, "systemType">,
  userId: number,
  server: IServerNotificationSetting | null | undefined,
  channel: IChannelNotificationSetting | null | undefined,
  now = Date.now(),
): boolean {
  // The channel entry is shared history. Personal calendar reminders own
  // notification timing, opt-outs and snooze, so this must not alert twice.
  if (message.systemType === "calendar_event_reminder") return false;
  if (Array.isArray(message.mentionUserIds) && !message.mentionUserIds.includes(userId)) return false;

  if (!areChannelNotificationsEnabled(server, channel, now)) return false;
  const level = effectiveNotificationLevel(server, channel);

  const mentioned = isMentionFor(message, userId, server);
  if (Array.isArray(message.mentionUserIds) || level === "mentions") return mentioned;
  return true;
}
