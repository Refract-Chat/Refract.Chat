import database from "../../models";
import { USER_AUTHOR_ATTRIBUTES } from "../lib/userAttributes";
const { ChannelPin, Message, User, Media } = database;

import { transformMediaObject } from "../lib/media";

function applyIconMedia(user: any): void {
  if (!user) return;
  user.icon = user.iconMedia ? transformMediaObject(user.iconMedia) : null;
  delete user.iconMedia;
}

export default class ChannelPinService {
  // Pin a message in a channel
  static async pinMessage(channelId: number, messageId: number, userId: number) {
    // Check if message belongs to channel
    const message = await Message.findOne({
      where: { id: messageId, channelId },
    });

    if (!message) {
      throw new Error("Message not found in this channel");
    }

    // Check if already pinned
    const existingPin = await ChannelPin.findOne({
      where: { channelId, messageId },
    });

    if (existingPin) {
      throw new Error("Message is already pinned");
    }

    // Create pin
    const pin = await ChannelPin.create({
      channelId,
      messageId,
      createdBy: userId,
    });

    return pin;
  }

  // Unpin a message from a channel
  static async unpinMessage(channelId: number, messageId: number) {
    const deleted = await ChannelPin.destroy({
      where: { channelId, messageId },
    });

    if (deleted === 0) {
      throw new Error("Pin not found");
    }

    return true;
  }

  // Get all pinned messages for a channel
  static async listPinnedMessages(channelId: number) {
    const pins = await ChannelPin.findAll({
      where: { channelId },
      order: [["createdAt", "DESC"]],
      include: [
        {
          model: Message,
          as: "message",
          include: [
            {
              model: User,
              as: "author",
              attributes: USER_AUTHOR_ATTRIBUTES,
              include: [
                {
                  model: Media,
                  as: "iconMedia",
                  attributes: [
                    "id",
                    "guid",
                    "mediaType",
                    "mediaSize",
                    "extension",
                    "storageUrl",
                    "createdAt",
                    "updatedAt",
                  ],
                },
              ],
            },
            {
              model: Media,
              as: "media",
              attributes: [
                "id",
                "guid",
                "mediaType",
                "mediaSize",
                "fileName",
                "extension",
                "storageUrl",
                "createdAt",
                "updatedAt",
              ],
            },
          ],
        },
        {
          model: User,
          as: "pinnedBy",
          attributes: USER_AUTHOR_ATTRIBUTES,
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
    });

    // pins left behind by messages deleted before deletion removed them too
    const live = pins.map((pin) => pin.toJSON()).filter((pin) => pin.message);

    return live.map((pinObj) => {
      applyIconMedia(pinObj.message.author);

      // transform message media
      if (pinObj.message.media && Array.isArray(pinObj.message.media)) {
        pinObj.message.media = pinObj.message.media.map(transformMediaObject);
      }

      applyIconMedia(pinObj.pinnedBy);

      return pinObj;
    });
  }
}
