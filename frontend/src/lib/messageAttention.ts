import {
  areChannelNotificationsEnabled,
  isMentionFor,
  shouldNotifyForServerMessage,
  type IChannelNotificationSetting,
  type IMessage,
  type IServerNotificationSetting,
  type IUserStatus,
} from "@refract-chat/sdk";

import { channelStore } from "./stores/channelStore.ts";
import { peerStore } from "./stores/peerStore.ts";
import { userStore } from "./stores/userStore.ts";

/**
 * Whether a message is for this user's attention: counted as unread,
 * counted as a mention, worth a sound or a popup. lib/stores/unreadStore
 * counts with these, and the notification bridges decide with them, so a
 * badge and a sound never disagree about the same message.
 */

/** this user's notification settings, by server and by channel (NotificationSettingsContext's snapshot) */
export interface NotificationSettingsSnapshot {
  servers: Record<number, IServerNotificationSetting>;
  channels: Record<number, IChannelNotificationSetting>;
}

export const NO_NOTIFICATION_SETTINGS: NotificationSettingsSnapshot = { servers: {}, channels: {} };

/**
 * Whether a message adds to this user's unread count: not their own, not
 * from someone they muted, and for them if it mentions anyone. A muted
 * channel still counts - it is shown dimmed - so this ignores notification
 * settings. Welcome events have no author and use the same mention audience.
 */
export function countsAsUnread(message: IMessage, selfId: number | null | undefined): boolean {
  const authorId = Number(message.createdBy ?? message.author?.id);
  const isSystemEvent =
    (message.systemType === "member_joined" || message.systemType === "calendar_event_reminder") &&
    message.createdBy === null &&
    !message.author;
  return (
    !!selfId &&
    peerStore.isLoaded() &&
    (!Array.isArray(message.mentionUserIds) || message.mentionUserIds.includes(selfId)) &&
    (isSystemEvent || (Number.isFinite(authorId) && authorId !== selfId && !peerStore.isMuted(authorId)))
  );
}

/** the server a message was posted in; live messages say, and any server's channels held can too */
export function serverIdOfMessage(message: IMessage): number | null {
  if (typeof message.serverId === "number") return message.serverId;
  return channelStore.serverOf(Number(message.channelId)) ?? null;
}

/** whether this message counts as mentioning the user, once their server's suppression settings apply */
export function mentionsCurrentUser(
  message: IMessage,
  selfId: number | null | undefined,
  settings: NotificationSettingsSnapshot,
): boolean {
  if (!selfId) return false;
  const serverId = serverIdOfMessage(message);
  const { servers, channels } = settings;
  if (serverId && !areChannelNotificationsEnabled(servers[serverId], channels[Number(message.channelId)])) return false;
  return isMentionFor(message, selfId, serverId ? servers[serverId] : undefined);
}

/**
 * Whether a message should make a sound, a popup or a desktop notification.
 * On top of counting as unread, a server message has to get past that
 * server's and channel's notification settings. Do not disturb is read from
 * the user store, which a status change reaches before any render; `self`'s
 * own status stands in until it has one.
 */
export function shouldNotifyForMessage(
  message: IMessage,
  self: { id: number; activeStatus?: IUserStatus | null } | null | undefined,
  settings: NotificationSettingsSnapshot,
): boolean {
  if (!self) return false;
  // Calendar prompts use their own persisted per-attendee delivery time and snooze.
  if (message.systemType === "calendar_event_reminder") return false;
  const ownStatus = userStore.presence.get(self.id)?.activeStatus ?? self.activeStatus;
  if (ownStatus === "dnd" || !countsAsUnread(message, self.id)) return false;
  const serverId = serverIdOfMessage(message);
  if (!serverId) return true;
  return shouldNotifyForServerMessage(
    message,
    self.id,
    settings.servers[serverId],
    settings.channels[Number(message.channelId)],
  );
}
