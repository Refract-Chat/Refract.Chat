import database from "../../models";
import { Op } from "sequelize";
const { ServerMemberRole, ServerRole, ChannelMember, ChannelServerRole, Channel, ServerMember, Server, ServerBan } =
  database;

import {
  ChannelType,
  serverPermissions,
  ServerPermission,
  ChannelPermission,
  hasServerPermission,
  hasChannelPermission,
  combineChannelPermissions,
  parsePermissionMask,
  privateChannelPermissions,
  ALL_CHANNEL_PERMISSIONS,
  BOT_ALLOWED_CHANNEL_PERMISSIONS,
  TIMEOUT_DENIED_CHANNEL_PERMISSIONS,
} from "@refract-chat/sdk";

import storage from "../redis/redis";
import BotAccessService from "./botAccess";

/** what a timed-out member loses: everything that puts something in front of other people */
const TIMEOUT_DENIED_PERMISSIONS = combineChannelPermissions(...TIMEOUT_DENIED_CHANNEL_PERMISSIONS);

export default class PermissionService {
  /**
   * get all roles for a user in a specific server
   */
  static async getRolesForUser(serverId: number, userId: number) {
    const memberRoles = await ServerMemberRole.findAll({
      where: { serverId, userId },
      include: [
        {
          model: ServerRole,
          as: "role",
          attributes: [
            "id",
            "name",
            "color",
            "serverPermissionMask",
            "defaultChannelPermissionMask",
            "position",
            "systemKey",
          ],
        },
      ],
      order: [[{ model: ServerRole, as: "role" }, "position", "ASC"]],
    });

    return memberRoles.map((mr) => mr.toJSON().role);
  }

  /**
   * get merged server permission bitmask for a user in a server
   */
  // --- internal calculation segregated from cache logic ------------
  private static async calculateUserServerPermissions(serverId: number, userId: number): Promise<bigint> {
    const roles = await this.getRolesForUser(serverId, userId);

    // merge all server permissions from all roles using OR logic
    let mergedPerms = 0n;
    roles.forEach((role) => {
      mergedPerms |= parsePermissionMask(role.serverPermissionMask);
    });

    // the owner holds everything whatever roles they carry; the owner role
    // says so too, but ownership is what decides it
    if (await this.isOwnerMember(serverId, userId)) {
      mergedPerms |= serverPermissions.server_admin;
    }

    return mergedPerms;
  }

  /** true when the user created the server and is still in it */
  private static async isOwnerMember(serverId: number, userId: number): Promise<boolean> {
    const server = await Server.findByPk(serverId, { attributes: ["id", "createdBy"] });
    if (!server || server.createdBy !== Number(userId)) return false;
    return !!(await ServerMember.findOne({ where: { serverId, userId }, attributes: ["id"] }));
  }

  /**
   * get merged server permission bitmask for a user in a server.
   *
   * this method now consults the redis cache and writes back on cache miss.
   * callers may continue to use the same name; the behaviour is transparent.
   */
  static async getUserServerPermissions(serverId: number, userId: number, fresh = false): Promise<bigint> {
    // Bots and their approval checks read current roles even if cache invalidation failed.
    const isBot = (await BotAccessService.policy(userId)).isBot;
    if (fresh || isBot)
      return BotAccessService.capServer(serverId, userId, await this.calculateUserServerPermissions(serverId, userId));
    // try cache first
    const cached = await storage.permissionCache.getServerPermissions(serverId, userId);
    if (cached !== null) {
      return BotAccessService.capServer(serverId, userId, cached);
    }

    const revision = await storage.permissionCache.getServerRevision(serverId, userId);
    const perms = await this.calculateUserServerPermissions(serverId, userId);
    if (!(await storage.permissionCache.setServerPermissions(serverId, userId, perms, revision))) {
      // A role change overtook this read. Never republish or return its old permissions.
      return this.getUserServerPermissions(serverId, userId, true);
    }
    return BotAccessService.capServer(serverId, userId, perms);
  }

  /**
   * get merged default channel permission bitmask for a user in a server
   */
  static async getUserDefaultChannelPermissions(serverId: number, userId: number): Promise<bigint> {
    const roles = await this.getRolesForUser(serverId, userId);

    // merge all default channel permissions from all roles using OR logic
    let mergedPerms = 0n;
    roles.forEach((role) => {
      mergedPerms |= parsePermissionMask(role.defaultChannelPermissionMask);
    });

    return BotAccessService.capChannel(serverId, userId, mergedPerms);
  }

  /**
   * check if user has a specific server permission
   */
  static async checkUserHasServerPermission(
    serverId: number,
    userId: number,
    permission: ServerPermission,
  ): Promise<boolean> {
    const userPerms = await this.getUserServerPermissions(serverId, userId);
    return hasServerPermission(userPerms, permission);
  }

  /**
   * get effective channel permissions for a user in a private channel
   */
  static async getUserPrivateChannelPermissions(channelId: number, userId: number): Promise<bigint> {
    const channelMember = await ChannelMember.findOne({
      where: { channelId, userId },
    });

    if (!channelMember) {
      return 0n;
    }

    // fixed by membership: everyone can talk, share their camera and their
    // screen; whoever started the conversation can also tidy it up
    return BotAccessService.capChannel(null, userId, privateChannelPermissions(channelMember.role));
  }

  /**
   * get effective channel permissions for a user in a server channel
   * calculates from user's server roles + channel-specific overrides
   */
  static async getUserServerChannelPermissions(channelId: number, serverId: number, userId: number): Promise<bigint> {
    const channel = await Channel.findByPk(channelId, { attributes: ["id", "isPrivate", "serverId"] });
    if (!channel || Number(channel.serverId) !== Number(serverId)) return 0n;

    const masks = await this.computeServerChannelMasks(serverId, [userId], [channel]);
    return masks.get(Number(userId))?.get(channel.id) ?? 0n;
  }

  /**
   * Effective channel masks for several users across several channels of one
   * server, in a fixed number of queries whatever the counts.
   *
   * Deny first:
   * - a member with no roles gets nothing, and neither does a non-member
   * - the owner and anyone holding `server_admin` get every channel permission,
   *   private channels included
   * - otherwise each role contributes its default channel mask plus its
   *   override's allow mask for that channel
   * - a private channel ignores a role that has no override entry there, so
   *   only roles on its access list contribute
   * - any role's deny mask removes the bit, whatever another role allows
   *
   * Timeouts and temporary voice access are not applied here; see
   * getUserChannelPermissions.
   */
  static async computeServerChannelMasks(
    serverId: number,
    userIds: number[],
    channels: Array<{ id: number; isPrivate?: boolean | null }>,
  ): Promise<Map<number, Map<number, bigint>>> {
    const result = new Map<number, Map<number, bigint>>();
    // results are keyed by number, whatever form the ids came in
    const uniqueUserIds = Array.from(new Set(userIds.map(Number)));
    serverId = Number(serverId);
    if (uniqueUserIds.length === 0 || channels.length === 0) return result;

    const [server, memberships, memberRoles, overrides, botUsers] = await Promise.all([
      Server.findByPk(serverId, { attributes: ["id", "createdBy"] }),
      ServerMember.findAll({ where: { serverId, userId: uniqueUserIds }, attributes: ["userId"] }),
      ServerMemberRole.findAll({
        where: { serverId, userId: uniqueUserIds },
        attributes: ["userId", "roleId"],
        include: [
          {
            model: ServerRole,
            as: "role",
            attributes: ["id", "serverPermissionMask", "defaultChannelPermissionMask"],
          },
        ],
      }),
      ChannelServerRole.findAll({
        where: { channelId: channels.map((channel) => channel.id) },
        attributes: ["channelId", "roleId", "allowPermissionMask", "denyPermissionMask"],
      }),
      // bots of ours: a copy of another instance's bot has no policy here, and goes by its roles
      database.User.findAll({ where: { id: uniqueUserIds, isBot: true, instanceId: null }, attributes: ["id"] }),
    ]);

    const members = new Set<number>(memberships.map((membership) => membership.userId));
    const botIds = new Set<number>(botUsers.map((user) => user.id));
    const botPolicies = new Map<number, any>();
    for (const userId of botIds) {
      const bot = await BotAccessService.active(userId, serverId);
      if (bot) botPolicies.set(userId, bot);
    }
    // Approvers are verified human identities, so this recursion stops after one level.
    // Calculate their channel masks in a batch, without any permission cache.
    const approverIds = Array.from(new Set<number>([...botPolicies.values()].map((bot) => bot.authorizedBy)));
    const approverMasks = approverIds.length
      ? await this.computeServerChannelMasks(serverId, approverIds, channels)
      : new Map<number, Map<number, bigint>>();

    const rolesByUser = new Map<number, Array<{ id: number; server: bigint; channel: bigint }>>();
    for (const memberRole of memberRoles) {
      if (!memberRole.role) continue;
      const roles = rolesByUser.get(memberRole.userId) ?? [];
      roles.push({
        id: memberRole.role.id,
        server: parsePermissionMask(memberRole.role.serverPermissionMask),
        channel: parsePermissionMask(memberRole.role.defaultChannelPermissionMask),
      });
      rolesByUser.set(memberRole.userId, roles);
    }

    // channelId -> roleId -> override
    const overridesByChannel = new Map<number, Map<number, { allow: bigint; deny: bigint }>>();
    for (const override of overrides) {
      const byRole = overridesByChannel.get(override.channelId) ?? new Map();
      byRole.set(override.roleId, {
        allow: parsePermissionMask(override.allowPermissionMask),
        deny: parsePermissionMask(override.denyPermissionMask),
      });
      overridesByChannel.set(override.channelId, byRole);
    }

    for (const userId of uniqueUserIds) {
      const masks = new Map<number, bigint>();
      result.set(userId, masks);

      const isBot = botIds.has(userId);
      const bot = botPolicies.get(userId);
      if (!members.has(userId) || (isBot && !bot)) {
        channels.forEach((channel) => masks.set(channel.id, 0n));
        continue;
      }

      const roles = rolesByUser.get(userId) ?? [];
      const isAdmin =
        !isBot &&
        (server?.createdBy === userId ||
          roles.some((role) => (role.server & serverPermissions.server_admin) === serverPermissions.server_admin));

      for (const channel of channels) {
        if (isAdmin) {
          masks.set(channel.id, ALL_CHANNEL_PERMISSIONS);
          continue;
        }

        const channelOverrides = overridesByChannel.get(channel.id);
        let allow = 0n;
        let deny = 0n;
        for (const role of roles) {
          const override = channelOverrides?.get(role.id);
          // not on a private channel's access list: this role adds nothing here
          if (channel.isPrivate && !override) continue;
          allow |= role.channel | (override?.allow ?? 0n);
          deny |= override?.deny ?? 0n;
        }
        masks.set(
          channel.id,
          isBot
            ? allow &
                ~deny &
                parsePermissionMask(bot.channelPermissionMask) &
                BOT_ALLOWED_CHANNEL_PERMISSIONS &
                (approverMasks.get(bot.authorizedBy)?.get(channel.id) ?? 0n)
            : allow & ~deny,
        );
      }
    }

    return result;
  }

  /** userId -> the channels of a server they can view */
  static async getViewableChannelIds(serverId: number, userIds: number[]): Promise<Map<number, Set<number>>> {
    const channels = await Channel.findAll({ where: { serverId }, attributes: ["id", "isPrivate"] });
    const masks = await this.computeServerChannelMasks(serverId, userIds, channels);

    const viewable = new Map<number, Set<number>>();
    masks.forEach((byChannel, userId) => {
      const channelIds = new Set<number>();
      byChannel.forEach((mask, channelId) => {
        if (hasChannelPermission(mask, "view_channel")) channelIds.add(channelId);
      });
      viewable.set(userId, channelIds);
    });
    return viewable;
  }

  /**
   * Which of the given users may see a server channel. Used to keep channel
   * events away from members who cannot open the channel.
   */
  static async filterUsersWhoCanView(
    channel: { id: number; serverId: number; type?: string | null; isPrivate?: boolean | null },
    userIds: number[],
  ): Promise<number[]> {
    const masks = await this.computeServerChannelMasks(channel.serverId, userIds, [channel]);
    const visible: number[] = [];
    for (const userId of new Set(userIds)) {
      const mask = masks.get(userId)?.get(channel.id) ?? 0n;
      if (hasChannelPermission(mask, "view_channel")) {
        visible.push(userId);
      } else if (
        channel.type === ChannelType.SERVER_VOICE &&
        (await storage.channelLive.hasTemporaryVoiceAccess(channel.id, userId)) &&
        !(await BotAccessService.policy(userId)).isBot
      ) {
        // moved here by a moderator: they can see it while the grant lasts
        visible.push(userId);
      }
    }
    return visible;
  }

  /**
   * get effective channel permissions for a user, handling both private and server channels
   */
  /**
   * attempt to fetch channel permissions from cache, with fallback to
   * database calculation. private channels are never cached globally.
   */
  static async getUserChannelPermissions(channelId: number, userId: number, fresh = false): Promise<bigint> {
    const channel = await Channel.findByPk(channelId);

    if (!channel) {
      return 0n;
    }
    const isBot = (await BotAccessService.policy(userId)).isBot;
    if (isBot) fresh = true;

    // private group channels: bypass cache altogether
    if (channel.type === ChannelType.PRIVATE) {
      return this.getUserPrivateChannelPermissions(channelId, userId);
    }

    if (channel.type !== ChannelType.PRIVATE && channel.serverId) {
      const serverId = channel.serverId;
      if (!(await ServerMember.findOne({ where: { serverId, userId }, attributes: ["id"] }))) return 0n;
      if (
        await ServerBan.findOne({
          where: { serverId, userId, [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: new Date() } }] },
          attributes: ["id"],
        })
      )
        return 0n;
      // Temporary voice access is never cached with permanent role permissions.
      const temporary =
        channel.type === ChannelType.SERVER_VOICE &&
        (await storage.channelLive.hasTemporaryVoiceAccess(channel.id, userId))
          ? combineChannelPermissions("view_channel", "connect")
          : 0n;
      const cached = fresh ? null : await storage.permissionCache.getChannelPermissions(serverId, channelId, userId);
      if (cached !== null) {
        return this.withoutTimedOutActions(serverId, userId, cached | temporary);
      }

      const revision = fresh
        ? undefined
        : await storage.permissionCache.getChannelRevision(serverId, channelId, userId);
      // Re-read privacy after capturing the revision: the channel lookup above
      // may have completed before a concurrent privacy/access-list change.
      const perms = await this.getUserServerChannelPermissions(channelId, serverId, userId);
      if (
        !fresh &&
        !(await storage.permissionCache.setChannelPermissions(serverId, channelId, userId, perms, revision))
      ) {
        return this.getUserChannelPermissions(channelId, userId, true);
      }
      return this.withoutTimedOutActions(serverId, userId, isBot ? perms : perms | temporary);
    }

    return 0n;
  }

  /**
   * strip what a timeout forbids, while one is running.
   *
   * Applied after the cache rather than stored in it: a timeout ends on its own
   * at a set time, and nothing would be there to invalidate the cache when it did.
   */
  private static async withoutTimedOutActions(serverId: number, userId: number, perms: bigint): Promise<bigint> {
    const member = await ServerMember.findOne({ where: { serverId, userId }, attributes: ["timeoutUntil"] });
    const timeoutUntil = member?.timeoutUntil ? new Date(member.timeoutUntil).getTime() : 0;
    return timeoutUntil > Date.now() ? perms & ~TIMEOUT_DENIED_PERMISSIONS : perms;
  }

  /**
   * check if user has all required server permissions
   */
  static async checkUserHasAllServerPermissions(
    serverId: number,
    userId: number,
    ...requiredPermissions: ServerPermission[]
  ): Promise<boolean> {
    const userPerms = await this.getUserServerPermissions(serverId, userId);

    // bypass check if user has server_admin
    if (hasServerPermission(userPerms, "server_admin")) {
      return true;
    }

    // check all required permissions
    return requiredPermissions.every((perm) => hasServerPermission(userPerms, perm));
  }

  /**
   * check if user has all required channel permissions
   */
  static async checkUserHasAllChannelPermissions(
    channelId: number,
    userId: number,
    ...requiredPermissions: ChannelPermission[]
  ): Promise<boolean> {
    const userPerms = await this.getUserChannelPermissions(channelId, userId);

    // check all required permissions
    return requiredPermissions.every((perm) => hasChannelPermission(userPerms, perm));
  }

  /**
   * check if user is a member of a channel (either direct member for private channels or server member for server channels)
   */
  static async isUserChannelMember(userId: number, channelId: number): Promise<boolean> {
    const channel = await Channel.findByPk(channelId);
    if (!channel) return false;

    // private channel - check channel membership
    if (!channel.serverId) {
      if ((await BotAccessService.policy(userId)).isBot) return false;
      const member = await ChannelMember.findOne({
        where: { channelId, userId },
      });
      return !!member;
    }

    // server channel - membership of the server is not enough on its own: the
    // channel may be private, or hidden from this member's roles
    const perms = await this.getUserChannelPermissions(channelId, userId);
    return hasChannelPermission(perms, "view_channel");
  }

  /**
   * get channel with basic info
   */
  static async getChannelById(channelId: number) {
    return Channel.findByPk(channelId);
  }

  // -----------------------------------------------------------------------
  // cache invalidation helpers (proxy to redis store)
  // -----------------------------------------------------------------------
  static async invalidateServerMember(serverId: number, userId: number): Promise<void> {
    await storage.permissionCache.invalidateServerMember(serverId, userId);
    const voice = require("./livekitRoom").default as typeof import("./livekitRoom").default;
    await voice.reconcilePermissions({ serverId }, userId);
  }

  static async invalidateRolePermissions(serverId: number, roleId: number): Promise<void> {
    await storage.permissionCache.invalidateRolePermissions(serverId, roleId);
    const voice = require("./livekitRoom").default as typeof import("./livekitRoom").default;
    await voice.reconcilePermissions({ serverId });
  }

  static async invalidateChannelPermissions(serverId: number, channelId: number): Promise<void> {
    await storage.permissionCache.invalidateChannelPermissions(serverId, channelId);
    const voice = require("./livekitRoom").default as typeof import("./livekitRoom").default;
    await voice.reconcilePermissions({ id: channelId });
  }
}
