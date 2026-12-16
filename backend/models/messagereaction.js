"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class MessageReaction extends Model {
    static associate(models) {
      MessageReaction.belongsTo(models.Message, {
        foreignKey: "messageId",
        as: "message",
      });

      MessageReaction.belongsTo(models.Channel, {
        foreignKey: "channelId",
        as: "channel",
      });

      MessageReaction.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "author",
      });

      MessageReaction.belongsTo(models.CustomEmoji, {
        foreignKey: "customEmojiId",
        as: "customEmoji",
      });
    }
  }

  MessageReaction.init(
    {
      messageId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      channelId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      createdBy: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      // unicode grapheme, or "custom:<customEmojiId>"
      emojiKey: {
        // Unicode collations can compare unrelated emoji as equal. Reaction
        // identity must compare their actual codepoints, including in indexes.
        type: DataTypes.STRING(64).BINARY,
        allowNull: false,
      },
      emoji: {
        type: DataTypes.STRING(64),
        allowNull: true,
      },
      customEmojiId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "MessageReaction",
      indexes: [
        {
          unique: true,
          fields: ["messageId", "createdBy", "emojiKey"],
          name: "message_reaction_user_emoji_unique",
        },
        {
          fields: ["messageId", "emojiKey"],
          name: "message_reactions_by_emoji",
        },
      ],
    },
  );
  return MessageReaction;
};
