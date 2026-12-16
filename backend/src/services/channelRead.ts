import database from "../../models";
const { ChannelRead, Message, Channel, ChannelMember, ServerMember } = database;

import redisStorage from "../redis/redis";

import { Op } from "sequelize";
import {
  hasChannelPermission,
  isChannelMuted,
  areChannelNotificationsEnabled,
  type IUnreadServerSource,
} from "@refract-chat/sdk";

import UserPeerSettingService from "./userPeerSetting";
import MentionService from "./mention";
import PermissionService from "./permission";
import NotificationSettingService from "./notificationSetting";

interface IUnreadRollup {
  /** channelId -> count, including zeros */
  channels: Record<number, number>;
  /** serverId -> count summed over its channels */
  servers: Record<number, number>;
  /** summed over every private channel (direct messages) */
  privateTotal: number;
}

export interface IUnreadSummary extends IUnreadRollup {
  /** the same roll-up, counting only unread messages that mention the user */
  mentions: IUnreadRollup;
  unreadServerSources: IUnreadServerSource[];
}

export interface IChannelBadgeCounts {
  unreadCount: number;
  /** the subset of `unreadCount` that mentions the user */
  mentionCount: number;
}

/** Unread counts stop here; clients show anything past 99 as "99+". Mentions are always counted in full. */
const MAX_UNREAD_COUNT = 100;

/** the later of two moments; either may arrive as a string from a raw row */
const later = (a: Date | string, b: Date | string): Date => {
  const first = new Date(a);
  const second = new Date(b);
  return first.getTime() >= second.getTime() ? first : second;
};

export default class ChannelReadService {
  /**
   * When the user came into a channel: when they joined its server or were
   * added to the channel, whichever is later. Nothing said before then is
   * unread to them.
   *
   * A server channel counts only through membership of its server. The
   * explicit member row its creator is given outlasts them leaving, and would
   * otherwise date their return to before they left.
   */
  private static async getEntryTime(userId: number, channelId: number): Promise<Date | null> {
    const [channel, channelMember] = await Promise.all([
      Channel.findByPk(channelId, { attributes: ["id", "serverId"] }),
      ChannelMember.findOne({ where: { userId, channelId }, attributes: ["createdAt"] }),
    ]);
    if (!channel) return null;
    if (!channel.serverId) return channelMember?.createdAt ?? null;

    const serverMember = await ServerMember.findOne({
      where: { serverId: channel.serverId, userId },
      attributes: ["createdAt"],
    });
    if (!serverMember) return null;
    return channelMember ? later(serverMember.createdAt, channelMember.createdAt) : serverMember.createdAt;
  }

  /**
   * initialize channel read state when user joins a channel
   * sets `lastReadAt` to the join time, so all previous messages are implicitly read
   */
  static async initializeChannelRead(userId: number, channelId: number): Promise<any> {
    try {
      // check if already initialized
      const existing = await ChannelRead.findOne({
        where: { userId, channelId },
      });

      if (existing) {
        return existing;
      }

      const initialLastReadAt = await this.getEntryTime(userId, channelId);

      if (!initialLastReadAt) {
        throw new Error("Channel member not found");
      }

      // create channel read record with join time as lastReadAt
      const channelRead = await ChannelRead.create({
        userId,
        channelId,
        lastReadAt: initialLastReadAt,
      });

      // cache in redis
      await redisStorage.channelRead.setChannelRead(userId, channelId, channelRead.toJSON());

      return channelRead;
    } catch (error) {
      console.error("Error initializing channel read:", error);
      throw error;
    }
  }

  /**
   * update read position (when user scrolls/reads a message)
   * updates redis immediately, queues db persist
   */
  static async updateReadPosition(userId: number, channelId: number, lastReadMessageId: number): Promise<any> {
    try {
      // get or create channel read record
      let channelRead = await ChannelRead.findOne({
        where: { userId, channelId },
      });

      if (!channelRead) {
        channelRead = await this.initializeChannelRead(userId, channelId);
      }

      // get message in the same channel to extract timestamp
      const message = await Message.findOne({
        where: {
          id: lastReadMessageId,
          channelId,
        },
      });
      if (!message) {
        throw new Error("Message not found");
      }

      const currentLastReadAtMs = new Date(channelRead.lastReadAt).getTime();
      const requestedLastReadAtMs = new Date(message.createdAt).getTime();

      // monotonic guard: never move read position backward
      if (requestedLastReadAtMs > currentLastReadAtMs) {
        await channelRead.update({
          lastReadAt: message.createdAt,
        });
      }

      // cache immediately in redis
      await redisStorage.channelRead.setChannelRead(userId, channelId, channelRead.toJSON());

      // db persistence happens via sequelize update (already persisted above)
      return channelRead;
    } catch (error) {
      console.error("Error updating read position:", error);
      throw error;
    }
  }

  /**
   * get read state for a channel (includes unread count)
   */
  static async getReadState(userId: number, channelId: number): Promise<any> {
    try {
      // try redis first
      let channelRead = await redisStorage.channelRead.getChannelRead(userId, channelId);

      // fallback to db
      if (!channelRead) {
        channelRead = await ChannelRead.findOne({
          where: { userId, channelId },
        });

        if (channelRead) {
          // cache it
          await redisStorage.channelRead.setChannelRead(userId, channelId, channelRead.toJSON());
        }
      }

      if (!channelRead) {
        try {
          channelRead = await this.initializeChannelRead(userId, channelId);
        } catch (error) {
          return null;
        }
      }

      if (channelRead && typeof channelRead.toJSON === "function") {
        channelRead = channelRead.toJSON();
      }

      const { unreadCount, mentionCount } = await this.getBadgeCounts(userId, channelId);

      return {
        ...channelRead,
        unreadCount,
        mentionCount,
      };
    } catch (error) {
      console.error("Error getting read state:", error);
      throw error;
    }
  }

  /**
   * get count of unread messages in a channel
   * unread = messages created after lastReadAt
   */
  static async getUnreadCount(userId: number, channelId: number): Promise<number> {
    return (await this.getBadgeCounts(userId, channelId)).unreadCount;
  }

  /**
   * unread and mention counts for one channel, from a single query
   */
  static async getBadgeCounts(userId: number, channelId: number): Promise<IChannelBadgeCounts> {
    try {
      const channelRead = await ChannelRead.findOne({
        where: { userId, channelId },
      });

      if (!channelRead) {
        // if no read record, any future messages are unread
        return { unreadCount: 0, mentionCount: 0 };
      }

      // a message you sent yourself is never unread to you, and neither is one
      // from a peer you have muted - the aggregate applies the same rule, and
      // the two disagreeing would show a badge the channel itself contradicts
      const [mutedPeerIds, channel] = await Promise.all([
        UserPeerSettingService.getMutedPeerIds(userId),
        Channel.findByPk(channelId, { attributes: ["serverId"] }),
      ]);
      const settings = channel?.serverId ? await NotificationSettingService.loadForUser(userId) : undefined;
      const serverSetting = settings?.servers.get(channel.serverId);
      const mentionsEnabled = areChannelNotificationsEnabled(serverSetting, settings?.channels.get(channelId));

      const audience = [MentionService.unreadAudience(userId), MentionService.fromOtherAuthor(userId, mutedPeerIds)];
      const since = {
        channelId,
        // a hidden message is not waiting to be read
        hiddenReason: null,
        createdAt: {
          [Op.gt]: channelRead.lastReadAt,
        },
      };
      // capped as the summary is, and mentions counted in full as there
      const [unread, row]: [any[], any] = await Promise.all([
        Message.findAll({
          attributes: ["id"],
          where: { [Op.and]: audience, ...since },
          order: [["createdAt", "DESC"]],
          limit: MAX_UNREAD_COUNT,
          raw: true,
        }),
        Message.findOne({
          attributes: MentionService.mentionBucketAttributes(userId),
          where: {
            [Op.and]: [...audience, { mentionUserIds: { [Op.ne]: null } }, MentionService.mentions(userId)],
            ...since,
          },
          raw: true,
        }),
      ]);

      // SUM over no rows is NULL, and MySQL hands it back as a string
      return {
        unreadCount: unread.length,
        mentionCount: mentionsEnabled
          ? MentionService.countMentions(MentionService.bucketsFromRow(row), serverSetting)
          : 0,
      };
    } catch (error) {
      console.error("Error calculating unread count:", error);
      throw error;
    }
  }

  /**
   * get unread counts for every channel the user can see
   * (optionally narrowed to one server)
   *
   * This drives the sidebar badges, so unlike `getUnreadCount` it has to answer
   * for channels the user has never opened. Those have no ChannelRead row yet,
   * so the cutoff falls back to when they joined - the same rule
   * `initializeChannelRead` would apply if the row were created now. Nothing is
   * written here: reading your unread counts should not create rows for every
   * channel on the instance.
   *
   * Counting is one grouped query rather than one query per channel, because
   * this runs on every page load for a user who may be in hundreds of channels.
   */
  /**
   * Every channel the user can see, and the moment before which it counts as
   * already read - their read position, or failing that the time they came
   * into it.
   *
   * Shared by the unread roll-up and the pending-urgent lookup: both ask the
   * same awkward question about which channels are reachable by which of the
   * two routes into them, and the answer is worth deriving only once.
   */
  static async getReadCutoffs(
    userId: number,
    serverId?: number,
  ): Promise<{
    cutoffByChannel: Map<number, Date>;
    owningServerByChannel: Map<number, number | null>;
  }> {
    // channels reachable through server membership
    const serverMembers = await ServerMember.findAll({
      where: serverId ? { userId, serverId } : { userId },
      attributes: ["serverId", "createdAt"],
    });

    const joinedAtByServer = new Map<number, Date>();
    serverMembers.forEach((member) => {
      joinedAtByServer.set(member.serverId, member.createdAt);
    });

    const serverChannels =
      joinedAtByServer.size > 0
        ? await Channel.findAll({
            where: { serverId: { [Op.in]: Array.from(joinedAtByServer.keys()) } },
            attributes: ["id", "serverId", "isPrivate"],
          })
        : [];

    // a server channel the user cannot view has no unread messages for them -
    // counting them would reveal that a private channel exists and is active
    const hiddenChannelIds = new Set<number>();
    const channelsByServer = new Map<number, typeof serverChannels>();
    serverChannels.forEach((channel) => {
      const group = channelsByServer.get(channel.serverId) ?? [];
      group.push(channel);
      channelsByServer.set(channel.serverId, group);
    });
    for (const [channelServerId, channels] of channelsByServer) {
      const masks = await PermissionService.computeServerChannelMasks(channelServerId, [userId], channels);
      channels.forEach((channel) => {
        if (!hasChannelPermission(masks.get(userId)?.get(channel.id) ?? 0n, "view_channel")) {
          hiddenChannelIds.add(channel.id);
        }
      });
    }

    // channels reachable through explicit membership (private channels, and
    // server channels a user was added to without joining the whole server)
    const channelMembers = await ChannelMember.findAll({
      where: { userId },
      attributes: ["channelId", "createdAt", "clearedAt"],
    });

    // an explicit member row carries no serverId, so the channel has to be
    // looked up before the server filter can be applied to it
    const memberChannels =
      channelMembers.length > 0
        ? await Channel.findAll({
            where: { id: { [Op.in]: channelMembers.map((member) => member.channelId) } },
            attributes: ["id", "serverId"],
          })
        : [];

    const serverIdByChannel = new Map<number, number | null>(
      memberChannels.map((channel) => [channel.id, channel.serverId ?? null] as const),
    );

    // channelId -> the time before which everything counts as already read
    const cutoffByChannel = new Map<number, Date>();

    serverChannels.forEach((channel) => {
      const joinedAt = joinedAtByServer.get(channel.serverId);
      if (joinedAt) cutoffByChannel.set(channel.id, joinedAt);
    });

    channelMembers.forEach((member) => {
      const owningServerId = serverIdByChannel.get(member.channelId) ?? null;

      // narrowing to one server drops private channels and other servers'
      if (serverId !== undefined && owningServerId !== serverId) return;

      // a server channel is reached through its server; the explicit row its
      // creator is given outlasts them leaving the server
      if (owningServerId !== null && !joinedAtByServer.has(owningServerId)) return;

      // being added to the channel after joining the server starts it later, and
      // deleting a conversation for yourself starts it again from then
      const cameIn = member.clearedAt ? later(member.createdAt, member.clearedAt) : member.createdAt;
      const joinedAt = cutoffByChannel.get(member.channelId);
      cutoffByChannel.set(member.channelId, joinedAt ? later(joinedAt, cameIn) : cameIn);
    });

    // a server channel the user cannot view is not theirs to count at all
    hiddenChannelIds.forEach((channelId) => cutoffByChannel.delete(channelId));

    // a read position moves the cutoff forward, never back to before they came
    // in: someone who left and was added back has seen nothing said meanwhile
    if (cutoffByChannel.size > 0) {
      const channelReads = await ChannelRead.findAll({
        where: { userId, channelId: { [Op.in]: Array.from(cutoffByChannel.keys()) } },
        attributes: ["channelId", "lastReadAt"],
      });

      channelReads.forEach((read) => {
        const enteredAt = cutoffByChannel.get(read.channelId);
        cutoffByChannel.set(read.channelId, enteredAt ? later(enteredAt, read.lastReadAt) : read.lastReadAt);
      });
    }

    const owningServerByChannel = new Map<number, number | null>(serverIdByChannel);
    serverChannels.forEach((channel) => {
      owningServerByChannel.set(channel.id, channel.serverId ?? null);
    });

    return { cutoffByChannel, owningServerByChannel };
  }

  /**
   * Urgent messages (`/!`) the user has not read yet.
   *
   * The reminder these drive has to survive a reload, so what is outstanding is
   * derived from the read position rather than tracked per device.
   */
  static async listPendingUrgent(userId: number, limit = 20): Promise<any[]> {
    const { cutoffByChannel } = await this.getReadCutoffs(userId);
    if (cutoffByChannel.size === 0) return [];

    const mutedPeerIds = await UserPeerSettingService.getMutedPeerIds(userId);

    const messages = await Message.findAll({
      where: {
        isUrgent: true,
        createdBy: { [Op.notIn]: [userId, ...mutedPeerIds] },
        // a hidden message is not waiting to be read
        hiddenReason: null,
        [Op.or]: Array.from(cutoffByChannel.entries()).map(([channelId, cutoff]) => ({
          channelId,
          createdAt: { [Op.gt]: cutoff },
        })),
      },
      order: [["createdAt", "DESC"]],
      limit,
    });

    return messages.map((message) => message.id);
  }

  static async getUnreadSummary(userId: number, serverId?: number): Promise<IUnreadSummary> {
    try {
      const { cutoffByChannel, owningServerByChannel } = await this.getReadCutoffs(userId, serverId);

      if (cutoffByChannel.size === 0) {
        return {
          channels: {},
          servers: {},
          privateTotal: 0,
          mentions: { channels: {}, servers: {}, privateTotal: 0 },
          unreadServerSources: [],
        };
      }

      // A muted peer raises no unread count anywhere, which is most of what
      // muting means; excluded here rather than in the client so the count the
      // client is given is already the one it should show.
      const [mutedPeerIds, notificationSettings] = await Promise.all([
        UserPeerSettingService.getMutedPeerIds(userId),
        NotificationSettingService.loadForUser(userId),
      ]);

      const unread = {
        [Op.and]: [MentionService.unreadAudience(userId), MentionService.fromOtherAuthor(userId, mutedPeerIds)],
        // a hidden message is not waiting to be read
        hiddenReason: null,
      };

      // Counted no further than MAX_UNREAD_COUNT (shown as 99+): each channel
      // reads at most that many of its newest unread messages, by its
      // (channelId, createdAt) index, however much was said since.
      const rows = await Promise.all(
        Array.from(cutoffByChannel.entries()).map(async ([channelId, cutoff]) => {
          const newest = await Message.findAll({
            attributes: ["id", "createdAt"],
            where: { ...unread, channelId, createdAt: { [Op.gt]: cutoff } },
            order: [
              ["createdAt", "DESC"],
              ["id", "DESC"],
            ],
            limit: MAX_UNREAD_COUNT,
            raw: true,
          });
          return {
            channelId,
            unreadCount: newest.length,
            lastUnreadAt: newest[0]?.createdAt ?? null,
            lastUnreadMessageId: newest.length ? Math.max(...newest.map((row: any) => Number(row.id))) : null,
          };
        }),
      );

      // Mentions are never capped: one query for every channel, each with its
      // own cutoff, over only the messages whose audience names this user.
      const mentionRows = await Message.findAll({
        attributes: ["channelId", ...MentionService.mentionBucketAttributes(userId)],
        where: {
          ...unread,
          [Op.and]: [...unread[Op.and], { mentionUserIds: { [Op.ne]: null } }, MentionService.mentions(userId)],
          [Op.or]: Array.from(cutoffByChannel.entries()).map(([channelId, cutoff]) => ({
            channelId,
            createdAt: { [Op.gt]: cutoff },
          })),
        },
        group: ["channelId"],
        raw: true,
      });
      const mentionsByChannel = new Map<number, any>(mentionRows.map((row: any) => [Number(row.channelId), row]));

      const channels: Record<number, number> = {};
      const mentionChannels: Record<number, number> = {};

      // channels with nothing unread still report 0, so a client that caches
      // these can clear a stale badge instead of keeping the old number
      cutoffByChannel.forEach((_cutoff, channelId) => {
        channels[channelId] = 0;
        mentionChannels[channelId] = 0;
      });

      rows.forEach((row: any) => {
        const channelId = Number(row.channelId);
        const owningServerId = owningServerByChannel.get(channelId) ?? null;
        channels[channelId] = Number(row.unreadCount) || 0;
        // what counts as a mention depends on what that server suppresses
        const serverSetting = owningServerId === null ? undefined : notificationSettings.servers.get(owningServerId);
        mentionChannels[channelId] = areChannelNotificationsEnabled(
          serverSetting,
          notificationSettings.channels.get(channelId),
        )
          ? MentionService.countMentions(MentionService.bucketsFromRow(mentionsByChannel.get(channelId)), serverSetting)
          : 0;
      });

      // A muted channel, or a channel in a muted server, keeps its own count -
      // the sidebar dims it rather than hiding it - but adds nothing to its
      // server's badge. Mention counts already apply mute and level settings.
      const isMuted = (channelId: number, owningServerId: number) =>
        isChannelMuted(notificationSettings.servers.get(owningServerId), notificationSettings.channels.get(channelId));

      // Rolled up here rather than in the client: the sidebar only ever loads
      // the channels of the server currently open, so it cannot add up the
      // unread counts of any other server for itself.
      const rollUp = (counts: Record<number, number>, skipMuted: boolean): IUnreadRollup => {
        const servers: Record<number, number> = {};
        let privateTotal = 0;

        Object.entries(counts).forEach(([channelId, count]) => {
          const owningServerId = owningServerByChannel.get(Number(channelId)) ?? null;

          if (owningServerId === null) {
            privateTotal += count;
            return;
          }

          const counted = skipMuted && isMuted(Number(channelId), owningServerId) ? 0 : count;
          servers[owningServerId] = (servers[owningServerId] ?? 0) + counted;
        });

        return { channels: counts, servers, privateTotal };
      };

      const unreadServerSources: IUnreadServerSource[] = rows.flatMap((row: any) => {
        const channelId = Number(row.channelId);
        const owningServerId = owningServerByChannel.get(channelId);
        if (!owningServerId || !channels[channelId] || isMuted(channelId, owningServerId)) return [];
        return [
          {
            channelId,
            serverId: owningServerId,
            lastMessageAt: new Date(row.lastUnreadAt).toISOString(),
            lastMessageId: Number(row.lastUnreadMessageId),
          },
        ];
      });
      return { ...rollUp(channels, true), mentions: rollUp(mentionChannels, false), unreadServerSources };
    } catch (error) {
      console.error("Error getting channel unread counts:", error);
      throw error;
    }
  }

  /**
   * channelId -> unread count, the shape most callers want
   */
  static async getChannelUnreadCounts(userId: number, serverId?: number): Promise<Record<number, number>> {
    const summary = await this.getUnreadSummary(userId, serverId);
    return summary.channels;
  }

  /**
   * Mark every channel of a server the user can see as read. Returns each
   * channel with its new read position, for telling the user's other devices.
   */
  static async markServerAllAsRead(
    userId: number,
    serverId: number,
  ): Promise<{ channelId: number; lastReadAt: any }[]> {
    const { cutoffByChannel } = await this.getReadCutoffs(userId, serverId);
    const marked: { channelId: number; lastReadAt: any }[] = [];
    for (const channelId of cutoffByChannel.keys()) {
      const channelRead = await this.markChannelAllAsRead(userId, channelId);
      marked.push({ channelId, lastReadAt: channelRead.lastReadAt });
    }
    return marked;
  }

  /**
   * mark all messages in a channel as read (bulk update lastReadAt to now)
   */
  static async markChannelAllAsRead(userId: number, channelId: number): Promise<any> {
    try {
      let channelRead = await ChannelRead.findOne({
        where: { userId, channelId },
      });

      if (!channelRead) {
        channelRead = await this.initializeChannelRead(userId, channelId);
      }

      // get the latest message time in channel
      const latestMessage = await Message.findOne({
        where: { channelId },
        order: [["createdAt", "DESC"]],
        attributes: ["createdAt"],
      });

      const now = new Date();

      // update to now (all current messages are now read)
      const newReadAt = latestMessage ? latestMessage.createdAt : now;

      await channelRead.update({
        lastReadAt: newReadAt,
      });

      // update redis
      await redisStorage.channelRead.setChannelRead(userId, channelId, channelRead.toJSON());

      return channelRead;
    } catch (error) {
      console.error("Error marking channel all as read:", error);
      throw error;
    }
  }

  /**
   * Make a change to who can see what in a server, and count every channel it
   * reveals to someone as read up to that moment.
   *
   * Unread counts start when a channel comes into view - being given a role, a
   * private channel opened to yours, a deny lifted - not when the member first
   * joined. Under deny first a member can sit in a server with nothing visible
   * for as long as they like, and otherwise the role that finally lets them in
   * lights up everything said since, mentions included.
   *
   * `userIds` narrows whose view is compared; null compares every member's.
   */
  static async applyAccessChange<T>(serverId: number, userIds: number[] | null, change: () => Promise<T>): Promise<T> {
    const viewers =
      userIds ??
      (await ServerMember.findAll({ where: { serverId }, attributes: ["userId"] })).map((member) => member.userId);
    if (viewers.length === 0) return change();

    const before = await PermissionService.getViewableChannelIds(serverId, viewers);
    const changedAt = new Date();
    const result = await change();
    const after = await PermissionService.getViewableChannelIds(serverId, viewers);

    const revealed = new Map<number, number[]>();
    after.forEach((channelIds, userId) => {
      const couldSee = before.get(userId);
      const gained = Array.from(channelIds).filter((channelId) => !couldSee?.has(channelId));
      if (gained.length > 0) revealed.set(userId, gained);
    });

    if (revealed.size > 0) await this.markReadUpTo(revealed, changedAt);
    return result;
  }

  /**
   * Move read positions up to `at` - creating them where there are none - for
   * each user in the channels given. A position already past `at` stays put.
   */
  private static async markReadUpTo(channelIdsByUser: Map<number, number[]>, at: Date): Promise<void> {
    const userIds = Array.from(channelIdsByUser.keys());
    const channelIds = Array.from(new Set(Array.from(channelIdsByUser.values()).flat()));

    const existing = await ChannelRead.findAll({
      where: { userId: userIds, channelId: channelIds },
      attributes: ["id", "userId", "channelId", "lastReadAt"],
    });
    const existingByPair = new Map<string, any>(existing.map((row) => [`${row.userId}:${row.channelId}`, row]));

    const behind: Array<{ id: number; userId: number; channelId: number }> = [];
    const missing: Array<{ userId: number; channelId: number; lastReadAt: Date }> = [];
    channelIdsByUser.forEach((ids, userId) => {
      ids.forEach((channelId) => {
        const row = existingByPair.get(`${userId}:${channelId}`);
        if (!row) {
          missing.push({ userId, channelId, lastReadAt: at });
        } else if (new Date(row.lastReadAt).getTime() < at.getTime()) {
          behind.push({ id: row.id, userId, channelId });
        }
      });
    });

    if (behind.length > 0) {
      await ChannelRead.update({ lastReadAt: at }, { where: { id: behind.map((row) => row.id) } });
      // only a row that already existed can have a cached copy to go stale
      await Promise.all(behind.map((row) => redisStorage.channelRead.removeChannelRead(row.userId, row.channelId)));
    }

    // a row created meanwhile - the user opened the channel - already has a
    // position at least this recent
    if (missing.length > 0) await ChannelRead.bulkCreate(missing, { ignoreDuplicates: true });
  }

  /**
   * Drop a user's read positions in a server's channels, when they leave it or
   * come back to it.
   *
   * Coming back is a fresh start: a position kept from before would count
   * everything said while they were away as unread.
   */
  static async forgetServer(userId: number, serverId: number): Promise<void> {
    const channels = await Channel.findAll({ where: { serverId }, attributes: ["id"] });
    if (channels.length === 0) return;

    const channelIds = channels.map((channel) => channel.id);
    await ChannelRead.destroy({ where: { userId, channelId: channelIds } });
    await Promise.all(channelIds.map((channelId) => redisStorage.channelRead.removeChannelRead(userId, channelId)));
  }
}
