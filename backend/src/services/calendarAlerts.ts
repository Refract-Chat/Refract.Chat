import { areChannelNotificationsEnabled } from "@refract-chat/sdk";
import database from "../../models";
import FriendshipService from "./friendship";
import NotificationSettingService from "./notificationSetting";
import UserPeerSettingService from "./userPeerSetting";

const { User } = database;

/** No channel has this id, so asking for it returns the server's own settings alone. */
const NO_CHANNEL = -1;

/**
 * Whether an event may alert someone right now: a reminder before it starts,
 * or the news that they were invited. Every way an alert reaches them (the
 * prompt in an open client, a desktop notification, a push to their phone)
 * asks here first, so their own choices hold everywhere:
 *
 * - **Do Not Disturb** holds everything back while it is set.
 * - **The server's notification settings**: nothing from a server they muted
 *   or set to "Nothing", nor from an event whose linked channel they muted or
 *   set to "Nothing". An alert about an event is addressed to them by name, so
 *   "Only mentions" lets it through.
 * - **People they muted**, and people on either side of a block: nothing about
 *   an event such a person created or invited them to.
 *
 * Nothing is lost by a refusal. An invitation still waits in the inbox, and a
 * reminder is delivered later if what held it back ends before the event starts.
 */
export async function calendarAlertsAllowed(
  userId: number,
  event: { serverId: number; channelId?: number | null },
  /** who the alert comes from: the event's creator and, for an invitee, whoever invited them */
  sources: readonly (number | null | undefined)[],
  now = Date.now(),
): Promise<boolean> {
  const user = await User.findByPk(userId, { attributes: ["id", "isBot", "chosenStatus"] });
  if (!user || user.isBot || user.chosenStatus === "dnd") return false;

  const settings = (
    await NotificationSettingService.loadForChannel([userId], event.serverId, event.channelId || NO_CHANNEL, now)
  ).get(userId);
  if (!areChannelNotificationsEnabled(settings?.server ?? null, settings?.channel ?? null, now)) return false;

  const others = [...new Set(sources.filter((id): id is number => typeof id === "number" && id !== userId))];
  if (others.length === 0) return true;
  const [muting, blocked] = await Promise.all([
    Promise.all(others.map((other) => UserPeerSettingService.getUsersMutingPeer(other, [userId]))),
    FriendshipService.getBlockedPartnerIds(userId),
  ]);
  return !muting.some((mutedBy) => mutedBy.has(userId)) && !others.some((other) => blocked.has(other));
}
