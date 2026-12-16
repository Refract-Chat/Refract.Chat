import { Op } from "sequelize";
import database from "../../models";
const { Server, ServerMember, User, Media, ServerMemberRole, ServerRole } = database;

import UserService from "./user";
import PermissionService from "./permission";
import ChannelReadService from "./channelRead";
import NotificationSettingService from "./notificationSetting";
import CalendarService from "./calendar";
import { ApplicationError } from "../lib/applicationError";
import { runTransaction } from "../lib/transaction";
import { withLock } from "../redis/locks";

import { MAX_NICKNAME_LENGTH } from "@refract-chat/sdk";
import ServerWelcomeService from "./serverWelcome";
import SocketService from "./socket";
export { MAX_NICKNAME_LENGTH } from "@refract-chat/sdk";

export default class ServerMemberService {
  static async list(serverId: number) {
    return ServerMember.findAll({ where: { serverId } });
  }

  /** the servers a user is a member of */
  static async listServerIdsForUser(userId: number): Promise<number[]> {
    const memberships = await ServerMember.findAll({ where: { userId }, attributes: ["serverId"] });
    return memberships.map((membership) => membership.serverId);
  }

  static async getUsersByServerId(serverId: number) {
    const members = await ServerMember.findAll({
      where: { serverId },
      include: [
        {
          model: User,
          as: "user",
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
        },
        {
          model: ServerMemberRole,
          as: "roles",
          include: [
            {
              model: ServerRole,
              as: "role",
              attributes: ["id", "name"], // we just need id for caching
            },
          ],
        },
      ],
    });

    return members.map((member) => {
      const memberObj = member.toJSON();

      if (memberObj.user) {
        memberObj.user = UserService.transformToStandard(memberObj.user);
      }

      return memberObj;
    });
  }

  static async checkMembership(serverId: number, userId: number) {
    const serverMember = await ServerMember.findOne({ where: { serverId, userId } });

    if (!serverMember) return null;

    return serverMember.toJSON();
  }

  static async searchMembers(serverId: number, searchQuery: string) {
    // search for members in a server by username
    const members = await ServerMember.findAll({
      where: { serverId },
      include: [
        {
          model: User,
          as: "user",
          where: {
            username: {
              [Op.like]: `%${searchQuery}%`,
            },
          },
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
        },
      ],
    });

    return members.map((member) => {
      const memberObj = member.toJSON();

      // use transformToStandard to properly handle media transformation
      if (memberObj.user) {
        memberObj.user = UserService.transformToStandard(memberObj.user);
      }

      return memberObj;
    });
  }

  static async addMember(serverId: number, userId: number, nickname?: string) {
    const user = await User.findByPk(userId, { attributes: ["id", "isBot"] });
    if (user?.isBot) {
      throw new ApplicationError(
        "insufficient_permissions",
        "Bots can only belong to the server that created them.",
        403,
      );
    }
    // check if user is already a member
    const existing = await ServerMember.findOne({ where: { serverId, userId } });
    if (existing) {
      throw new Error("user is already a member of this server");
    }

    // read positions left from an earlier membership would count everything
    // said while they were away as unread
    await ChannelReadService.forgetServer(userId, serverId);

    let serverMember: any;
    try {
      serverMember = await ServerMember.create({ serverId, userId, nickname: nickname || null });
    } catch (error: any) {
      if (error?.name === "SequelizeUniqueConstraintError") throw new Error("user is already a member of this server");
      throw error;
    }

    // assign default role if server has one configured
    const server = await Server.findByPk(serverId);
    if (server?.defaultRoleId) {
      await ServerMemberRole.create({
        serverId,
        serverMemberId: serverMember.id,
        userId,
        roleId: server.defaultRoleId,
      });
    }

    // invalidate permission cache for the newly added member
    await PermissionService.invalidateServerMember(serverId, userId);

    await ServerWelcomeService.memberJoined(serverId, userId);
    // their open clients hear the server's events from now on
    await SocketService.syncServerRoom(serverId, [userId]);

    return serverMember.toJSON();
  }

  static async removeMember(serverId: number, userId: number) {
    // Calendar edits and delivery use this same lock. A write that started before
    // removal must finish before cleanup, so it cannot restore a departed attendee.
    return withLock(`calendar:${serverId}`, async () => {
      const deleted = await runTransaction(async (transaction) => {
        await Server.findByPk(serverId, { transaction, lock: transaction.LOCK.UPDATE });
        const deleted = await ServerMember.destroy({ where: { serverId, userId }, transaction });
        // Also repair remnants on a retry after the membership was already removed.
        await CalendarService.forgetMember(serverId, userId, transaction);
        return deleted;
      });

      if (deleted > 0) {
        await SocketService.syncServerRoom(serverId, [userId]);
        await PermissionService.invalidateServerMember(serverId, userId);
        await ChannelReadService.forgetServer(userId, serverId);
        // a returning member starts from the defaults, as with their read positions
        await NotificationSettingService.forgetServer(userId, serverId);
      }

      return deleted > 0;
    });
  }

  /**
   * A nickname as it will be stored: trimmed, at most 32 characters, and null
   * for none. Undefined when the value is not a nickname at all.
   */
  static cleanNickname(value: unknown): string | null | undefined {
    if (value === null) return null;
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim().replace(/\s+/g, " ");
    if (trimmed.length === 0) return null;
    return trimmed.length > MAX_NICKNAME_LENGTH ? undefined : trimmed;
  }

  static async setNickname(serverId: number, userId: number, nickname: string | null) {
    const member = await ServerMember.findOne({ where: { serverId, userId } });
    if (!member) return null;
    await member.update({ nickname });
    return member;
  }

  // role management methods

  static async assignRoleToMember(serverId: number, userId: number, roleId: number) {
    await this.requireHumanRoleTarget(userId);
    const member = await ServerMember.findOne({ where: { serverId, userId } });
    if (!member) throw new Error("server member not found");

    // check if role assignment already exists
    const existing = await ServerMemberRole.findOne({
      where: { serverMemberId: member.id, roleId },
    });
    if (existing) throw new Error("user already has this role");

    const result = await ServerMemberRole.create({
      serverId,
      serverMemberId: member.id,
      userId,
      roleId,
    });

    // invalidate permission cache for this user
    await PermissionService.invalidateServerMember(serverId, userId);

    return result;
  }

  static async removeRoleFromMember(serverId: number, userId: number, roleId: number) {
    await this.requireHumanRoleTarget(userId);
    const member = await ServerMember.findOne({ where: { serverId, userId } });
    if (!member) throw new Error("server member not found");

    const deleted = await ServerMemberRole.destroy({
      where: { serverMemberId: member.id, roleId },
    });

    // invalidate permission cache for this user if role was deleted
    if (deleted > 0) {
      await PermissionService.invalidateServerMember(serverId, userId);
    }

    return deleted > 0;
  }

  // helper functions

  private static async requireHumanRoleTarget(userId: number): Promise<void> {
    // a bot of ours: its roles are part of what was approved for it
    if (await User.findOne({ where: { id: userId, isBot: true, instanceId: null }, attributes: ["id"] })) {
      throw new ApplicationError("insufficient_permissions", "Manage bot roles in Server Settings > Bots.", 403);
    }
  }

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
}
