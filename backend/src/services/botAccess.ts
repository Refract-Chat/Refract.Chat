import { Op, Transaction } from "sequelize";
import {
  BOT_ALLOWED_CHANNEL_PERMISSIONS,
  BOT_ALLOWED_SERVER_PERMISSIONS,
  expandServerPermissions,
  hasServerPermission,
  parsePermissionMask,
  serverPermissions,
  type ITokenPayload,
} from "@refract-chat/sdk";
import database from "../../models";
import FederationPolicy from "../federation/policy";

/** Bot policy is read live, outside the human permission cache. Missing policy fails closed. */
export default class BotAccessService {
  static async policy(userId: number): Promise<{ isBot: boolean; bot: any | null }> {
    const user = await database.User.findByPk(userId, { attributes: ["isBot", "instanceId"] });
    // Only a bot this instance keeps has a policy here. A copy of another instance's bot is
    // marked as one for people to see, and goes by its roles like any member from elsewhere.
    if (!user?.isBot || user.instanceId) return { isBot: false, bot: null };
    const bot = await database.ServerBot.findOne({ where: { userId } });
    return { isBot: true, bot };
  }

  /**
   * Whether an account can stand behind a bot, which only ever acts with the
   * authority of whoever approved it: a person, in good standing. One of ours,
   * or a member from another instance, as the copy held of them here, for as
   * long as this instance still deals with theirs. That instance is what
   * vouches for who they are, so once it is refused, or federation is off,
   * nothing does.
   */
  static async canApprove(user: any, transaction?: Transaction): Promise<boolean> {
    if (!user || user.isBot) return false;
    if (!user.instanceId) return ["USER", "MOD", "ADMIN"].includes(user.instanceRole);
    // a copy of someone from elsewhere is only ever an ordinary user here
    if (user.instanceRole !== "USER") return false;
    const instance = await database.Instance.findByPk(user.instanceId, {
      attributes: ["baseUrl", "trust"],
      transaction,
    });
    return instance?.trust === "approved" && FederationPolicy.isAllowed(instance.baseUrl);
  }

  static enabled(bot: any, serverId: number): boolean {
    return !!bot && bot.enabled === true && !bot.deletedAt && Number(bot.serverId) === Number(serverId);
  }

  static async active(userId: number, serverId: number): Promise<any | null> {
    const assessment = await this.assess(userId, serverId);
    return assessment.reason === null ? assessment.bot : null;
  }

  /** The management status and authentication use exactly the same live checks. */
  static async assess(
    userId: number,
    serverId: number,
    transaction?: Transaction,
    knownBot?: any,
  ): Promise<{ bot: any | null; reason: string | null }> {
    const bot = knownBot ?? (await database.ServerBot.findOne({ where: { userId }, transaction }));
    const deny = (reason: string) => ({ bot, reason });
    if (!bot || Number(bot.serverId) !== Number(serverId)) return deny("The bot's server is unavailable.");
    if (bot.deletedAt) return deny("This bot has been deleted.");
    if (!bot.enabled) return deny("This bot is disabled.");
    const [user, server, member, ban] = await Promise.all([
      database.User.findByPk(userId, { attributes: ["isBot", "instanceId", "instanceRole"], transaction }),
      database.Server.findByPk(serverId, { attributes: ["instanceId", "createdBy"], transaction }),
      database.ServerMember.findOne({ where: { serverId, userId }, attributes: ["id"], transaction }),
      database.ServerBan.findOne({
        where: { serverId, userId, [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: new Date() } }] },
        attributes: ["id"],
        transaction,
      }),
    ]);
    if (!user || !user.isBot || user.instanceId || user.instanceRole !== "USER")
      return deny("The bot account is unavailable.");
    if (!server || server.instanceId) return deny("The bot's server is unavailable.");
    if (!member) return deny("The bot is no longer a member of this server.");
    if (ban) return deny("This bot is banned from the server.");
    // A retained token must not outlive the approving human's authority. An admin
    // may reapprove by rotating it; createdBy remains an immutable audit field.
    const approver = await database.User.findByPk(bot.authorizedBy, {
      attributes: ["id", "isBot", "instanceId", "instanceRole"],
      transaction,
    });
    if (!(await this.canApprove(approver, transaction)))
      return deny("The approving account is unavailable. An owner or administrator must approve new access.");
    const [approvalMembership, approvalBan] = await Promise.all([
      database.ServerMember.findOne({ where: { serverId, userId: approver.id }, transaction }),
      database.ServerBan.findOne({
        where: {
          serverId,
          userId: approver.id,
          [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: new Date() } }],
        },
        attributes: ["id"],
        transaction,
      }),
    ]);
    if (!approvalMembership)
      return deny("The approving member has left this server. An owner or administrator must approve new access.");
    if (approvalBan) return deny("The approving member is banned from this server.");
    if (approvalMembership.timeoutUntil && new Date(approvalMembership.timeoutUntil).getTime() > Date.now())
      return deny("The approving member is timed out.");
    const assignments = await database.ServerMemberRole.findAll({
      where: { serverId, userId: approver.id },
      attributes: ["roleId"],
      transaction,
    });
    const roles = await database.ServerRole.findAll({
      where: { serverId, id: assignments.map((row) => row.roleId) },
      attributes: ["serverPermissionMask"],
      transaction,
    });
    const mask =
      server.createdBy === approver.id
        ? serverPermissions.server_admin
        : roles.reduce((merged, role) => merged | parsePermissionMask(role.serverPermissionMask), 0n);
    return hasServerPermission(mask, "create_bots")
      ? { bot, reason: null }
      : deny("The approving member no longer has Create bots permission.");
  }

  static async authenticate(claims: ITokenPayload): Promise<any | null> {
    if (claims.type !== "BOT" || !Number.isSafeInteger(claims.serverId) || claims.serverId! <= 0) return null;
    return this.active(claims.userId, claims.serverId!);
  }

  static async capServer(serverId: number, userId: number, mask: bigint): Promise<bigint> {
    const { isBot } = await this.policy(userId);
    if (!isBot) return mask;
    const bot = await this.active(userId, serverId);
    if (!bot) return 0n;
    const permissions = require("./permission").default as typeof import("./permission").default;
    const approverMask = await permissions.getUserServerPermissions(serverId, bot.authorizedBy, true);
    return (
      expandServerPermissions(mask) &
      expandServerPermissions(approverMask) &
      parsePermissionMask(bot.serverPermissionMask) &
      BOT_ALLOWED_SERVER_PERMISSIONS
    );
  }

  static async capChannel(serverId: number | null, userId: number, mask: bigint, channelId?: number): Promise<bigint> {
    const { isBot } = await this.policy(userId);
    if (!isBot) return mask;
    if (!serverId) return 0n;
    const bot = await this.active(userId, serverId);
    if (!bot) return 0n;
    const permissions = require("./permission").default as typeof import("./permission").default;
    const approverMask = channelId
      ? await permissions.getUserChannelPermissions(channelId, bot.authorizedBy, true)
      : await permissions.getUserDefaultChannelPermissions(serverId, bot.authorizedBy);
    return mask & approverMask & parsePermissionMask(bot.channelPermissionMask) & BOT_ALLOWED_CHANNEL_PERMISSIONS;
  }
}
