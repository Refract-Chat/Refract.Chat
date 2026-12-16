import database from "../../models";
import { USER_STANDARD_FEDERATED_ATTRIBUTES } from "../lib/userAttributes";
import { Op, fn, col, literal, type Transaction } from "sequelize";
const {
  Channel,
  ChannelMember,
  User,
  Server,
  ServerMember,
  Media,
  Message,
  MessageMedia,
  MessageReaction,
  ChannelPin,
  ChannelRead,
  ChannelServerRole,
  ChannelCategory,
  UserNotificationSetting,
  sequelize,
} = database;

import {
  ChannelType,
  SocketEventType,
  combineChannelPermissions,
  hasChannelPermission,
  serializePermissions,
  MAX_LAST_MESSAGE_PREVIEW,
  guidInstance,
  type IChannelLastMessage,
} from "@refract-chat/sdk";

import { generateGuid } from "../lib/utils";
import { applyFederationFields } from "../lib/federationFields";
import { ApplicationError } from "../lib/applicationError";
import { runTransaction } from "../lib/transaction";
import storage from "../redis/redis";
import { withLock } from "../redis/locks";
import PermissionService from "./permission";
import UserService from "./user";
import ChannelMemberService, { OWN_CHOICE_ATTRIBUTES } from "./channelMember";
import FriendshipService from "./friendship";
import CategoryService from "./category";
import SocketService from "./socket";
import PollService from "./poll";
import MessageSearchIndexService from "./messageSearchIndex";
import MessageCleanupService from "./messageCleanup";
import MediaService from "./media";
import { appLogger } from "../middleware/logging";
import RoleOverrideService from "./roleOverride";

// channel service does nto perform any permissions checking!

export default class ChannelService {
  private static userInclude = {
    model: User,
    as: "user",
    attributes: USER_STANDARD_FEDERATED_ATTRIBUTES,
    include: [
      {
        model: Media,
        as: "iconMedia",
        attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
      },
      {
        model: Media,
        as: "bannerMedia",
        attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
      },
    ],
  };

  private static async getPrivateChannelMembers(channelIds: number | number[]) {
    const members = await ChannelMember.findAll({
      where: { channelId: Array.isArray(channelIds) ? { [Op.in]: channelIds } : channelIds },
      // whether someone hid or deleted the conversation is theirs alone
      attributes: { exclude: OWN_CHOICE_ATTRIBUTES },
      include: [ChannelService.userInclude],
    });

    return members.map((member) => {
      const memberObj = member.toJSON();
      if (memberObj.user) {
        memberObj.user = UserService.transformToStandard(memberObj.user);
      }
      return memberObj;
    });
  }

  static async getCount(): Promise<number> {
    const count = await Channel.count();
    return count;
  }

  static async getById(channelId: number) {
    const channel = await Channel.findByPk(channelId, { include: [{ model: ChannelMember, as: "members" }] });

    if (!channel) return null;

    return channel.toJSON();
  }

  static async getByGuid(channelGuid: string) {
    return Channel.findOne({
      where: { guid: channelGuid },
      include: [{ model: Server, as: "server" }],
    });
  }

  static async listAll() {
    return Channel.findAll({ include: [{ model: ChannelMember, as: "members" }] });
  }

  static async listByServer(serverId: number) {
    return Channel.findAll({
      where: { serverId },
      order: [
        ["position", "ASC"],
        ["id", "ASC"],
      ],
    });
  }

  static async listByServerForUser(serverId: number, userId: number) {
    // get all channels for a server where the user has access
    // user needs to be a member of the server
    const serverMembership = await ServerMember.findOne({ where: { serverId, userId } });
    if (!serverMembership) return [];

    const lists = await ChannelService.listVisibleForUsers(serverId, [userId]);
    return lists.get(userId) ?? [];
  }

  /** channelId -> ids of the roles with an entry for that channel (its access list) */
  static async getAccessRoleIds(channelIds: number[]): Promise<Map<number, number[]>> {
    const byChannel = new Map<number, number[]>();
    if (channelIds.length === 0) return byChannel;

    const rows = await ChannelServerRole.findAll({
      where: { channelId: channelIds },
      attributes: ["channelId", "roleId"],
    });
    for (const row of rows) {
      const roleIds = byChannel.get(row.channelId) ?? [];
      roleIds.push(row.roleId);
      byChannel.set(row.channelId, roleIds);
    }
    return byChannel;
  }

  /**
   * The channels of a server each user can see, in sidebar order. Each carries
   * that user's permission mask, so the client need not work it out, and the
   * channel's access list.
   */
  static async listVisibleForUsers(serverId: number, userIds: number[]): Promise<Map<number, any[]>> {
    const channels = await Channel.findAll({
      where: { serverId },
      order: [
        ["position", "ASC"],
        ["id", "ASC"],
      ],
    });

    const [masks, accessRoleIds] = await Promise.all([
      PermissionService.computeServerChannelMasks(serverId, userIds, channels),
      ChannelService.getAccessRoleIds(channels.map((channel) => channel.id)),
    ]);

    const lists = new Map<number, any[]>();
    for (const userId of new Set(userIds)) {
      const visible: any[] = [];
      for (const channel of channels) {
        let mask = masks.get(userId)?.get(channel.id) ?? 0n;

        // moved here by a moderator: visible and joinable while the grant lasts
        if (
          !hasChannelPermission(mask, "view_channel") &&
          channel.type === ChannelType.SERVER_VOICE &&
          (await storage.channelLive.hasTemporaryVoiceAccess(channel.id, userId))
        ) {
          mask |= combineChannelPermissions("view_channel", "connect");
        }

        if (!hasChannelPermission(mask, "view_channel")) continue;

        visible.push({
          ...applyFederationFields(channel.toJSON()),
          permissions: serializePermissions(mask),
          accessRoleIds: accessRoleIds.get(channel.id) ?? [],
        });
      }
      lists.set(userId, visible);
    }
    return lists;
  }

  /**
   * Send each of these users the server's channel list as they can see it.
   *
   * Never broadcast one list to the whole server: that would show everyone the
   * private channels. `createdChannelId` also announces a new channel to the
   * users who can see it.
   */
  static async emitServerChannelsUpdatedToUsers(serverId: number, userIds: number[], createdChannelId?: number) {
    const connected = await SocketService.getConnectedUserIds(userIds);
    if (connected.length) await ChannelService.sendChannelLists(serverId, connected, createdChannelId);

    // instances with members here get the new layout in a fresh snapshot, whoever of ours is online
    const FederationEvents = require("../federation/events").default as typeof import("../federation/events").default;
    await FederationEvents.serverChanged(serverId);
  }

  private static async sendChannelLists(serverId: number, connected: number[], createdChannelId?: number) {
    const [lists, categories, occupied] = await Promise.all([
      ChannelService.listVisibleForUsers(serverId, connected),
      CategoryService.getByServerId(serverId),
      ChannelService.getOccupiedCategoryIds(serverId),
    ]);

    for (const userId of connected) {
      const channels = lists.get(userId) ?? [];
      await SocketService.emitToUser(userId, SocketEventType.SERVER_CHANNELS_UPDATED, {
        serverId,
        channels,
        categories: ChannelService.categoriesShownWith(categories, occupied, channels),
      });

      const created = createdChannelId ? channels.find((channel) => channel.id === createdChannelId) : undefined;
      if (created) {
        await SocketService.emitToUser(userId, SocketEventType.CHANNEL_CREATED, { serverId, channel: created });
      }
    }
  }

  /** ids of a server's categories that hold at least one channel */
  static async getOccupiedCategoryIds(serverId: number): Promise<Set<number>> {
    const channels = await Channel.findAll({ where: { serverId }, attributes: ["categoryId"] });
    return new Set<number>(
      channels
        .map((channel) => channel.categoryId)
        .filter((categoryId) => categoryId !== null && categoryId !== undefined),
    );
  }

  /**
   * The categories to show someone, given the channels they can see: empty
   * ones - somewhere to put a channel - and ones holding a channel they can
   * see. A category holding only channels hidden from them is left out, name
   * and all.
   */
  static categoriesShownWith<T extends { id: number }>(
    categories: T[],
    occupiedCategoryIds: Set<number>,
    visibleChannels: Array<{ categoryId?: number | null }>,
  ): T[] {
    const shown = new Set(visibleChannels.map((channel) => channel.categoryId));
    return categories.filter((category) => !occupiedCategoryIds.has(category.id) || shown.has(category.id));
  }

  /**
   * Put channels and categories where a sidebar drag left them: each channel
   * into its category at its position, each category at its position. Only
   * what actually moved is written, in one transaction.
   *
   * A channel the caller cannot see is refused as if it did not exist, so the
   * request cannot be used to find out that it does.
   */
  static async applyLayout(
    serverId: number,
    viewerId: number,
    viewerSeesEverything: boolean,
    channels: Array<{ id: number; categoryId: number | null; position: number }>,
    categories: Array<{ id: number; position: number }>,
  ): Promise<{ code: "channel_not_found" | "category_not_found"; message: string } | null> {
    const [serverChannels, serverCategories] = await Promise.all([
      Channel.findAll({ where: { serverId }, attributes: ["id", "categoryId", "position", "isPrivate"] }),
      ChannelCategory.findAll({ where: { serverId }, attributes: ["id", "position"] }),
    ]);
    const channelById = new Map<number, any>(serverChannels.map((channel) => [channel.id, channel]));
    const categoryById = new Map<number, any>(serverCategories.map((category) => [category.id, category]));

    const moving = channels.map((placement) => channelById.get(placement.id));
    if (moving.some((channel) => !channel)) {
      return { code: "channel_not_found", message: "a channel in the layout is not in this server" };
    }
    if (!viewerSeesEverything && moving.length > 0) {
      const masks = await PermissionService.computeServerChannelMasks(serverId, [viewerId], moving);
      const viewerMasks = masks.get(Number(viewerId));
      if (moving.some((channel) => !hasChannelPermission(viewerMasks?.get(channel.id) ?? 0n, "view_channel"))) {
        return { code: "channel_not_found", message: "a channel in the layout is not in this server" };
      }
    }

    const referencedCategoryIds = [
      ...channels.map((placement) => placement.categoryId).filter((categoryId) => categoryId !== null),
      ...categories.map((placement) => placement.id),
    ];
    if (referencedCategoryIds.some((categoryId) => !categoryById.has(categoryId as number))) {
      return { code: "category_not_found", message: "a category in the layout is not in this server" };
    }

    await sequelize.transaction(async (transaction: any) => {
      for (const placement of channels) {
        const channel = channelById.get(placement.id);
        const movesCategory = (channel.categoryId ?? null) !== placement.categoryId;
        if (!movesCategory && channel.position === placement.position) continue;
        await Channel.update(
          {
            categoryId: placement.categoryId,
            position: placement.position,
            // dragged into another category, it keeps its permissions rather than following the new one
            ...(movesCategory ? { syncedWithCategory: false } : {}),
          },
          { where: { id: placement.id }, transaction },
        );
      }

      for (const placement of categories) {
        if (categoryById.get(placement.id).position === placement.position) continue;
        await ChannelCategory.update({ position: placement.position }, { where: { id: placement.id }, transaction });
      }
    });

    return null;
  }

  /** emitServerChannelsUpdatedToUsers for every member of the server */
  static async emitServerChannelsUpdated(serverId: number, createdChannelId?: number) {
    const members = await ServerMember.findAll({ where: { serverId }, attributes: ["userId"] });
    await ChannelService.emitServerChannelsUpdatedToUsers(
      serverId,
      members.map((member) => member.userId),
      createdChannelId,
    );
  }

  /**
   * Make `roleIds` exactly the roles on a channel's access list. A role taken
   * off loses its entry, including any allow/deny it carried there.
   */
  static async setAccessRoles(serverId: number, channelId: number, roleIds: number[]) {
    const channel = await Channel.findOne({ where: { id: channelId, serverId }, attributes: ["isPrivate"] });
    await RoleOverrideService.setAccessRoles(ChannelServerRole, { serverId, channelId }, roleIds, !!channel?.isPrivate);

    await PermissionService.invalidateChannelPermissions(serverId, channelId);
  }

  /** ids of the private channels a user is in, without hydrating members */
  static async listPrivateChannelIdsForUser(userId: number): Promise<number[]> {
    const channels = await Channel.findAll({
      where: { serverId: null, type: ChannelType.PRIVATE },
      attributes: ["id"],
      include: [{ model: ChannelMember, as: "members", required: true, where: { userId }, attributes: [] }],
    });
    return channels.map((channel) => channel.id);
  }

  static async listPrivateChannelsForUser(userId: number) {
    // get all private channels where the user is a member
    // private channels have serverId = null and type = 'private'
    const channels = await Channel.findAll({
      where: { serverId: null, type: ChannelType.PRIVATE },
      include: [
        {
          model: ChannelMember,
          as: "members",
          required: true,
          where: { userId },
        },
      ],
    });

    if (channels.length === 0) return [];

    // Batch member hydration so query count stays constant as conversations grow.
    const channelIds = channels.map((channel) => channel.id);
    const [members, blockedPartnerIds, friendIds, latest] = await Promise.all([
      ChannelService.getPrivateChannelMembers(channelIds),
      FriendshipService.getBlockedPartnerIds(userId),
      UserService.friendIdsOf(userId),
      // each one's newest message, so a list can put the most recent first and preview it
      Message.findAll({
        attributes: ["channelId", [fn("MAX", col("id")), "lastMessageId"]],
        where: { channelId: { [Op.in]: channelIds }, hiddenReason: null },
        group: ["channelId"],
        raw: true,
      }),
    ]);
    const lastIds = (latest as any[]).map((row) => Number(row.lastMessageId)).filter((id) => id > 0);
    const lastMessages = lastIds.length
      ? await Message.findAll({
          where: { id: { [Op.in]: lastIds } },
          attributes: ["id", "channelId", "content", "createdBy", "createdAt"],
          include: [{ model: Media, as: "media", attributes: ["id"], through: { attributes: [] } }],
        })
      : [];
    const lastMessageByChannel = new Map<number, IChannelLastMessage>(
      lastMessages.map((message: any) => [
        message.channelId,
        {
          id: message.id,
          content: String(message.content ?? "").slice(0, MAX_LAST_MESSAGE_PREVIEW),
          createdBy: message.createdBy,
          createdAt: new Date(message.createdAt).toISOString(),
          hasMedia: (message.media?.length ?? 0) > 0,
        },
      ]),
    );
    const membersByChannel = new Map<number, typeof members>();
    for (const member of members) {
      const group = membersByChannel.get(member.channelId) ?? [];
      group.push(member);
      membersByChannel.set(member.channelId, group);
    }

    return Promise.all(
      channels.map(async (channel) => {
        const allMembers = membersByChannel.get(channel.id) ?? [];
        const others = allMembers.filter((member) => member.userId !== userId);
        // only a one-to-one conversation can be closed; friends never are, unless blocked
        const partnerId = others.length === 1 ? others[0].userId : null;
        const messagingRefusal =
          partnerId === null
            ? null
            : blockedPartnerIds.has(partnerId)
              ? "messaging_blocked"
              : friendIds.has(partnerId)
                ? null
                : await UserService.messagingRefusal(userId, partnerId);
        // the include above holds only the user's own membership
        const own = channel.members?.[0];
        return {
          ...applyFederationFields(channel.toJSON()),
          members: allMembers,
          ...ChannelMemberService.visibilityOf(own ?? {}),
          messagingRefusal,
          lastMessageAt: lastMessageByChannel.get(channel.id)?.createdAt ?? null,
          lastMessage: lastMessageByChannel.get(channel.id) ?? null,
        };
      }),
    );
  }

  /**
   * The other person in a one-to-one direct message, or null if this is not
   * one: a server channel, a group conversation, or a channel the user is not in.
   */
  static async getDirectMessagePartnerId(channelId: number, userId: number): Promise<number | null> {
    const channel = await Channel.findByPk(channelId, { attributes: ["id", "serverId", "type"] });
    if (!channel || channel.serverId || channel.type !== ChannelType.PRIVATE) return null;

    const members = await ChannelMember.findAll({ where: { channelId }, attributes: ["userId"] });
    if (members.length !== 2) return null;

    const memberIds = members.map((member) => member.userId);
    if (!memberIds.includes(userId)) return null;

    return memberIds.find((memberId) => memberId !== userId) ?? null;
  }

  /**
   * Why a user may not send into a channel, react, vote, buzz or call there, or
   * null if they may: a block, or the other person's "Who can message me".
   *
   * Only one-to-one direct messages are affected. In a group conversation or a
   * server channel one member cannot silence the whole room. Nothing is
   * removed: the conversation stays readable.
   *
   * When the conversation is ours and the other person is elsewhere, their
   * instance is asked (and the answer kept briefly). If it can't be reached the
   * message is sent, and waits for it as any other does.
   */
  static async messagingRefusal(
    channelId: number,
    userId: number,
  ): Promise<"messaging_blocked" | "messaging_not_allowed" | null> {
    const partnerId = await ChannelService.getDirectMessagePartnerId(channelId, userId);
    if (partnerId === null) return null;

    const refusal = await UserService.messagingRefusal(userId, partnerId);
    if (refusal) return refusal;

    const [channel, users] = await Promise.all([
      Channel.findByPk(channelId, { attributes: ["instanceId"] }),
      User.findAll({ where: { id: [userId, partnerId] }, attributes: ["id", "guid", "instanceId"] }),
    ]);
    const sender = users.find((user) => user.id === userId);
    const partner = users.find((user) => user.id === partnerId);
    // a conversation another instance owns is decided there when the message is passed on
    if (channel?.instanceId || !partner?.instanceId || !sender || sender.instanceId) return null;

    const FederationClient = require("../federation/client").default as typeof import("../federation/client").default;
    try {
      await FederationClient.assertDeliverable(guidInstance(partner.guid)!, partner.guid, sender.guid, "message");
      return null;
    } catch (error: any) {
      if (error?.code === "messaging_blocked" || error?.code === "messaging_not_allowed") return error.code;
      return null;
    }
  }

  /** a private channel with its members, as createPrivateChannel answers with it */
  static async getPrivateChannel(channelId: number) {
    const channel = await Channel.findByPk(channelId);
    if (!channel || channel.type !== ChannelType.PRIVATE) return null;
    return {
      ...applyFederationFields(channel.toJSON()),
      members: await ChannelService.getPrivateChannelMembers(channel.id),
    };
  }

  /**
   * The conversation with exactly these people, whoever owns it, if there is
   * one; with `ours`, only one this instance owns.
   */
  static async findPrivateChannelByMembers(userIds: number[], options: { ours?: boolean } = {}) {
    const wanted = [...new Set(userIds)].sort((a, b) => a - b);
    if (wanted.length === 0) return null;
    // Start with one member's conversations and join their complete member
    // lists. Looking up each candidate separately grows with the user's history.
    const candidates = await ChannelMember.findAll({
      where: { userId: wanted[0] },
      attributes: ["id"],
      include: [
        {
          model: Channel,
          as: "channel",
          required: true,
          where: { serverId: null, type: ChannelType.PRIVATE, ...(options.ours ? { instanceId: null } : {}) },
          include: [{ model: ChannelMember, as: "members", attributes: ["userId"] }],
        },
      ],
    });
    for (const candidate of candidates) {
      const channel = candidate.channel;
      const members = channel.members.map((member) => member.userId).sort((a, b) => a - b);
      if (members.length === wanted.length && members.every((id, index) => id === wanted[index])) return channel;
    }
    return null;
  }

  /** The lock held while a conversation among exactly these people is found or made. */
  static privateChannelLock(userIds: number[]): string {
    return `dm:${[...new Set(userIds)].sort((a, b) => a - b).join(",")}`;
  }

  /**
   * The conversation among these people: the one there is, whoever owns it,
   * or a new one owned here. One at a time per set of people, so starting it
   * twice at once makes one.
   */
  static async createPrivateChannel(userIds: number[]) {
    userIds = [...new Set(userIds)];
    if (userIds.length < 2) {
      throw new Error("private channel requires at least 2 users");
    }

    // Check before reading an existing conversation or creating any records.
    if (await User.findOne({ where: { id: userIds, isBot: true }, attributes: ["id"] })) {
      throw new ApplicationError("insufficient_permissions", "Bots cannot join private conversations.", 403);
    }

    return withLock(ChannelService.privateChannelLock(userIds), async () => {
      let channel = await ChannelService.findPrivateChannelByMembers(userIds);
      if (!channel) {
        channel = await runTransaction(async (transaction) => {
          const created = await Channel.create(
            {
              serverId: null,
              categoryId: null,
              guid: generateGuid("channel"),
              name: null,
              type: ChannelType.PRIVATE,
              createdBy: userIds[0],
            },
            { transaction },
          );
          // A failed member insert must not leave a partial conversation that
          // later lookups could mistake for a complete one.
          for (let i = 0; i < userIds.length; i++) {
            await ChannelMemberService.addMember(
              created.id,
              userIds[i],
              i === 0 ? "ADMIN" : "MEMBER",
              undefined,
              transaction,
            );
          }
          return created;
        });
      }
      const members = await ChannelService.getPrivateChannelMembers(channel.id);
      return { ...applyFederationFields(channel.toJSON()), members };
    });
  }

  static async create(payload: {
    serverId: number;
    name?: string;
    type?: string;
    categoryId?: number;
    createdBy: number;
    isPrivate?: boolean;
    accessRoleIds?: number[];
    isNsfw?: boolean;
  }) {
    const categoryId = payload.categoryId ?? null;
    const maxPosition = await Channel.max("position", {
      where: {
        serverId: payload.serverId,
        categoryId,
      },
    });
    const nextPosition = typeof maxPosition === "number" && Number.isFinite(maxPosition) ? maxPosition + 1 : 0;

    const channel = await Channel.create({
      serverId: payload.serverId,
      categoryId,

      guid: generateGuid("channel"),

      name: payload.name || null,
      type: payload.type || "text",
      position: nextPosition,
      createdBy: payload.createdBy,
      isPrivate: payload.isPrivate === true,
      isNsfw: payload.isNsfw === true,
    });

    if (payload.accessRoleIds?.length) {
      await ChannelService.setAccessRoles(payload.serverId, channel.id, payload.accessRoleIds);
    }

    // add creator as member and initialize read state
    await ChannelMemberService.addMember(channel.id, payload.createdBy, "ADMIN");
    return channel;
  }

  /**
   * A copy of a channel just below it in its category: type, topic, limits,
   * privacy and every role entry. Nothing said in it is copied.
   */
  static async duplicate(sourceId: number, createdBy: number, name?: string) {
    const source = await Channel.findByPk(sourceId);
    if (!source) throw new Error("channel not found");

    const channel = await sequelize.transaction(async (transaction: any) => {
      // make room just below the original
      await Channel.increment("position", {
        by: 1,
        where: {
          serverId: source.serverId,
          categoryId: source.categoryId ?? null,
          position: { [Op.gt]: source.position },
        },
        transaction,
      });

      const copy = await Channel.create(
        {
          serverId: source.serverId,
          categoryId: source.categoryId ?? null,
          guid: generateGuid("channel"),
          name: name || source.name,
          type: source.type,
          description: source.description,
          position: source.position + 1,
          createdBy,
          isPrivate: source.isPrivate,
          slowModeSeconds: source.slowModeSeconds,
          isNsfw: source.isNsfw,
          userLimit: source.userLimit,
          syncedWithCategory: source.syncedWithCategory,
        },
        { transaction },
      );

      const rows = await ChannelServerRole.findAll({ where: { channelId: sourceId }, transaction });
      if (rows.length > 0) {
        await ChannelServerRole.bulkCreate(
          rows.map((row) => ({
            serverId: source.serverId,
            channelId: copy.id,
            roleId: row.roleId,
            allowPermissionMask: row.allowPermissionMask,
            denyPermissionMask: row.denyPermissionMask,
          })),
          { transaction },
        );
      }
      return copy;
    });

    // as ChannelService.create does for a new channel
    await ChannelMemberService.addMember(channel.id, createdBy, "ADMIN");
    return channel;
  }

  /**
   * Seconds this user must still wait before posting in a channel with slow
   * mode, or 0. Anyone who can delete others' messages is not held to it.
   */
  static async slowModeWait(
    channel: { id: number; type?: string | null; slowModeSeconds?: number | null },
    userId: number,
    permissions: bigint,
  ): Promise<number> {
    const seconds = channel.slowModeSeconds ?? 0;
    if (seconds <= 0 || channel.type !== ChannelType.SERVER_TEXT) return 0;
    if (hasChannelPermission(permissions, "manage_messages")) return 0;

    const last = await Message.findOne({
      where: { channelId: channel.id, createdBy: userId },
      order: [["createdAt", "DESC"]],
      attributes: ["createdAt"],
    });
    if (!last) return 0;
    const readyAt = new Date(last.createdAt).getTime() + seconds * 1000;
    return Math.max(0, Math.ceil((readyAt - Date.now()) / 1000));
  }

  static async update(channelId: number, changes: Partial<any>) {
    const channel = await Channel.findByPk(channelId);
    if (!channel) return null;
    await channel.update(changes);
    return channel;
  }

  /** Recheck membership and the last-member decision together with the mutation. */
  static async removePrivateMember(
    channelId: number,
    actingUserId: number,
    targetUserId: number,
    deleteIfLast = false,
  ) {
    const deletion = await runTransaction(async (transaction) => {
      const channel = await Channel.findByPk(channelId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!channel || channel.type !== ChannelType.PRIVATE || channel.instanceId)
        throw new ApplicationError("channel_not_found", "That conversation no longer exists.", 404);
      const members = await ChannelMember.findAll({ where: { channelId }, transaction });
      const acting = members.find((member) => member.userId === actingUserId);
      if (!acting || (actingUserId !== targetUserId && acting.role !== "ADMIN"))
        throw new ApplicationError("insufficient_permissions", "You cannot remove this member.", 403);
      if (!members.some((member) => member.userId === targetUserId))
        throw new ApplicationError("not_a_member", "That person is no longer in the conversation.", 404);
      if (members.length === 1) {
        if (!deleteIfLast || actingUserId !== targetUserId)
          throw new ApplicationError(
            "last_channel_member",
            "You are the last member. Confirm deleting this conversation and its messages to leave.",
            409,
          );
        const voice = require("./livekitRoom").default as typeof import("./livekitRoom").default;
        const endVoice = await voice.prepareChannelDeletion(channelId, channel.guid, transaction);
        return { media: await this.deleteRecords(channelId, transaction), endVoice };
      }
      // Confirmation never authorizes deleting a conversation someone else is still in.
      await ChannelMember.destroy({ where: { channelId, userId: targetUserId }, transaction });
      return null;
    });
    if (deletion !== null) {
      MessageSearchIndexService.removeChannel(channelId);
      await deletion.endVoice();
      await this.purgeDeletedAttachments(deletion.media);
    } else {
      const voice = require("./livekitRoom").default as typeof import("./livekitRoom").default;
      await voice.reconcilePermissions({ id: channelId }, targetUserId);
      // The departure committed even if LiveKit needs to retry its kick.
      await SocketService.emitToUser(targetUserId, SocketEventType.VOICE_DISCONNECTED, { channelId });
    }
  }

  static async delete(channelId: number) {
    const existing = await Channel.findByPk(channelId, { attributes: ["serverId"] });
    if (!existing) return false;
    const remove = () =>
      runTransaction(async (transaction) => {
        // Calendar saves validate their channel under the server lock. Match
        // that lock order before taking the channel lock so an already validated
        // event cannot restore links and attendees after deletion cleans them up.
        if (existing.serverId) await Server.findByPk(existing.serverId, { transaction, lock: transaction.LOCK.UPDATE });
        const channel = await Channel.findByPk(channelId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!channel) return null;
        const voice = require("./livekitRoom").default as typeof import("./livekitRoom").default;
        const endVoice = await voice.prepareChannelDeletion(channelId, channel.guid, transaction);
        return { media: await this.deleteRecords(channelId, transaction), endVoice };
      });
    const deletion = existing.serverId ? await withLock(`calendar:${existing.serverId}`, remove) : await remove();
    if (deletion === null) return false;
    MessageSearchIndexService.removeChannel(channelId);
    await deletion.endVoice();
    await this.purgeDeletedAttachments(deletion.media);
    return true;
  }

  private static async purgeDeletedAttachments(mediaIds: number[]) {
    try {
      await MediaService.purgeRemoved(mediaIds);
    } catch {
      appLogger.warn("[channel] deleted attachments await cleanup", { count: mediaIds.length });
    }
  }

  private static async deleteRecords(channelId: number, transaction: Transaction): Promise<number[]> {
    const doomed = literal(`(SELECT \`id\` FROM \`Messages\` WHERE \`channelId\` = ${Number(channelId)})`);
    const orphanedMedia = await MessageCleanupService.orphanedAttachmentIds(doomed, transaction);
    // delete related records before deleting the channel (cascade delete workaround for SQLite)
    await MessageReaction.destroy({ where: { channelId }, transaction });
    await MessageMedia.destroy({ where: { messageId: { [Op.in]: doomed } }, transaction });
    await ChannelMember.destroy({ where: { channelId }, transaction });
    await ChannelRead.destroy({ where: { channelId }, transaction });
    await ChannelPin.destroy({ where: { channelId }, transaction });
    await ChannelServerRole.destroy({ where: { channelId }, transaction });
    await UserNotificationSetting.destroy({ where: { channelId }, transaction });
    const calendarEvents = await database.CalendarEvent.findAll({
      where: { channelId },
      attributes: ["id", "serverId", "createdBy"],
      transaction,
    });
    if (calendarEvents.length) {
      const eventIds = calendarEvents.map((event) => event.id);
      const invitations = await database.CalendarInvitation.findAll({
        where: { eventId: eventIds },
        attributes: ["userId"],
        transaction,
      });
      await database.CalendarInvitation.destroy({ where: { eventId: eventIds }, transaction });
      // Attendees were chosen from this channel's members; an event's creator attends regardless.
      for (const event of calendarEvents)
        await database.CalendarReminder.destroy({
          where: { eventId: event.id, userId: { [Op.ne]: event.createdBy } },
          transaction,
        });
      transaction.afterCommit(async () => {
        for (const userId of new Set<number>(invitations.map((invitation) => invitation.userId)))
          await SocketService.emitToUser(userId, SocketEventType.CALENDAR_INVITATIONS_UPDATED, {});
        for (const event of calendarEvents)
          await SocketService.emitToServer(event.serverId, SocketEventType.CALENDAR_UPDATED, {
            serverId: event.serverId,
            eventId: event.id,
            change: "updated",
          });
      });
    }
    await database.CalendarEvent.update({ channelId: null }, { where: { channelId }, transaction });
    await PollService.deleteForChannels([channelId], transaction);
    await Message.destroy({ where: { channelId }, transaction });
    await Channel.destroy({ where: { id: channelId }, transaction });
    await MediaService.markMedia(orphanedMedia, "removed", transaction);
    return orphanedMedia;
  }
}
