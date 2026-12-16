import { Op } from "sequelize";

import database from "../../models";

const { MessageMedia } = database;

/**
 * What deleting messages has to be careful of.
 *
 * A forward reuses the original's media rather than copying the file, so an
 * attachment on a deleted message may still be shown by one that stays. Only
 * attachments nothing else shows go to media cleanup.
 */
export default class MessageCleanupService {
  /**
   * Attachments on the doomed messages that nothing else shows. `doomed` is a
   * list of ids, or a subquery selecting them.
   */
  static async orphanedAttachmentIds(doomed: number[] | any, transaction?: any): Promise<number[]> {
    const attached = await MessageMedia.findAll({
      where: { messageId: { [Op.in]: doomed } },
      attributes: ["mediaId"],
      transaction,
    });
    const mediaIds = Array.from(new Set<number>(attached.map((row) => row.mediaId)));
    if (mediaIds.length === 0) return [];

    const sharedElsewhere = await MessageMedia.findAll({
      where: { mediaId: mediaIds, messageId: { [Op.notIn]: doomed } },
      attributes: ["mediaId"],
      transaction,
    });
    const shared = new Set<number>(sharedElsewhere.map((row) => row.mediaId));
    return mediaIds.filter((mediaId) => !shared.has(mediaId));
  }
}
