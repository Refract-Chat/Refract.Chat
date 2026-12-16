import database from "../../models";
const { ChannelMember, Channel, User, Media, ServerBot } = database;

import { Op, type Transaction } from "sequelize";
import UserService from "./user";
import ChannelReadService from "./channelRead";
import { ApplicationError } from "../lib/applicationError";
import { runTransaction } from "../lib/transaction";

/**
 * A member's own choices about a direct message. Anyone listing the members of
 * a conversation leaves these out: that someone hid or deleted it is theirs.
 */
export const OWN_CHOICE_ATTRIBUTES = ["hiddenAt", "clearedAt"];

const toIso = (date: Date | null | undefined) => (date ? new Date(date).toISOString() : null);

export default class ChannelMemberService {
  static async list(channelId: number) {
    return ChannelMember.findAll({ where: { channelId } });
  }

  static async getUserIdsByChannelId(channelId: number) {
    const members = await ChannelMember.findAll({
      where: { channelId },
      attributes: ["userId"],
    });
    return members.map((m) => m.userId);
  }

  static async getUsersByChannelId(channelId: number) {
    const members = await ChannelMember.findAll({
      where: { channelId },
      attributes: { exclude: OWN_CHOICE_ATTRIBUTES },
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

  static async checkMembership(channelId: number, userId: number) {
    return ChannelMember.findOne({ where: { channelId, userId } });
  }

  static async addMember(
    channelId: number,
    userId: number,
    role: string = "MEMBER",
    actingUserId?: number,
    transaction?: Transaction,
  ) {
    const user = await User.findByPk(userId, { attributes: ["id", "isBot"], transaction });
    if (user?.isBot) {
      const channel = await Channel.findByPk(channelId, { attributes: ["serverId"], transaction });
      const bot =
        channel?.serverId &&
        (await ServerBot.findOne({ where: { userId, serverId: channel.serverId, enabled: true }, transaction }));
      if (!bot) {
        throw new ApplicationError(
          "insufficient_permissions",
          "Bots can only access channels in their own server.",
          403,
        );
      }
    }
    const createMember = async (transaction: Transaction) => {
      // Private departures/deletion take the same lock, so a new member cannot
      // be lost to a final-member confirmation based on an earlier count.
      const channel = await Channel.findByPk(channelId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!channel) throw new ApplicationError("channel_not_found", "That conversation no longer exists.", 404);
      if (
        actingUserId !== undefined &&
        !(await ChannelMember.findOne({ where: { channelId, userId: actingUserId }, transaction }))
      ) {
        throw new ApplicationError("not_a_member", "You are no longer in this conversation.", 403);
      }
      return ChannelMember.create({ channelId, userId, role }, { transaction });
    };
    const member = await (transaction ? createMember(transaction) : runTransaction(createMember));

    // Cache read state only after the membership is committed. An outer
    // transaction can still roll back a whole conversation's creation.
    const initializeRead = async () => {
      try {
        await ChannelReadService.initializeChannelRead(userId, channelId);
      } catch (error) {
        // log but don't fail the join if read state init fails
        console.error("Error initializing channel read state:", error);
      }
    };
    if (transaction) transaction.afterCommit(initializeRead);
    else await initializeRead();

    return member;
  }

  /** hidden and deleted-for-me, as the member's own devices are told it */
  static visibilityOf(member: { hiddenAt?: Date | null; clearedAt?: Date | null }) {
    return { hiddenAt: toIso(member.hiddenAt), clearedAt: toIso(member.clearedAt) };
  }

  /**
   * Take a direct message out of, or back into, the member's list. Hiding also
   * reads it: a badge for a conversation that is not listed has nowhere to go.
   * Null when they are not in it; otherwise the membership, and the read state
   * hiding left behind.
   */
  static async setHidden(channelId: number, userId: number, hidden: boolean) {
    const member = await ChannelMember.findOne({ where: { channelId, userId } });
    if (!member) return null;
    await member.update({ hiddenAt: hidden ? new Date() : null });
    const channelRead = hidden ? await ChannelReadService.markChannelAllAsRead(userId, channelId) : null;
    return { member, channelRead };
  }

  /**
   * Delete a direct message for one member: everything said so far stops being
   * theirs to see, and it leaves their list until the next message.
   */
  static async clearHistory(channelId: number, userId: number) {
    const member = await ChannelMember.findOne({ where: { channelId, userId } });
    if (!member) return null;
    const now = new Date();
    await member.update({ hiddenAt: now, clearedAt: now });
    const channelRead = await ChannelReadService.markChannelAllAsRead(userId, channelId);
    return { member, channelRead };
  }

  /** whether a message said at `createdAt` was deleted for someone whose history starts at `clearedAt` */
  static isCleared(clearedAt: Date | null | undefined, createdAt: Date | number | string): boolean {
    return !!clearedAt && new Date(createdAt).getTime() <= new Date(clearedAt).getTime();
  }

  /** before this moment nothing in the channel is the user's to see; null when they never deleted it */
  static async getClearedAt(channelId: number, userId: number): Promise<Date | null> {
    const member = await ChannelMember.findOne({ where: { channelId, userId }, attributes: ["clearedAt"] });
    return member?.clearedAt ?? null;
  }

  /** a new message brings the conversation back for everyone who hid it */
  static async showToAll(channelId: number, transaction?: any) {
    await ChannelMember.update({ hiddenAt: null }, { where: { channelId, hiddenAt: { [Op.ne]: null } }, transaction });
  }
}
