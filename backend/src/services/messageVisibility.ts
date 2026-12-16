import { Op } from "sequelize";
import { SocketEventType, type MessageHiddenReason } from "@refract-chat/sdk";

import database from "../../models";
import SocketService from "./socket";

const { Channel, Message } = database;

/**
 * Hiding messages without deleting them.
 *
 * A hidden message stays in the log with its content; clients show it
 * collapsed, for anyone to reveal. It no longer counts as unread. Each channel
 * affected is told which author's messages changed from when, rather than
 * given a list of ids, since a ban can hide thousands.
 */
export default class MessageVisibilityService {
  /**
   * Hide what someone said in a server's channels, from `since` on (all of it
   * when null). Messages already hidden keep their reason. Returns how many.
   */
  static async hideInServer(
    serverId: number,
    authorId: number,
    reason: MessageHiddenReason,
    since: Date | null,
  ): Promise<number> {
    return this.setInServer(serverId, authorId, since, { hiddenReason: reason, hiddenAt: new Date() }, null);
  }

  /** show again what was hidden for `reason` */
  static async unhideInServer(serverId: number, authorId: number, reason: MessageHiddenReason): Promise<number> {
    return this.setInServer(serverId, authorId, null, { hiddenReason: null, hiddenAt: null }, reason);
  }

  private static async setInServer(
    serverId: number,
    authorId: number,
    since: Date | null,
    changes: { hiddenReason: MessageHiddenReason | null; hiddenAt: Date | null },
    onlyReason: MessageHiddenReason | null,
  ): Promise<number> {
    const channels = await Channel.findAll({ where: { serverId }, attributes: ["id"] });
    let total = 0;

    for (const channel of channels) {
      const [changed] = await Message.update(changes, {
        where: {
          channelId: channel.id,
          createdBy: authorId,
          hiddenReason: onlyReason,
          ...(since ? { createdAt: { [Op.gte]: since } } : {}),
        },
      });
      if (!changed) continue;
      total += changed;

      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED, {
        channelId: channel.id,
        authorId,
        since: since ? since.getTime() : null,
        hiddenReason: changes.hiddenReason,
      });
    }
    return total;
  }
}
