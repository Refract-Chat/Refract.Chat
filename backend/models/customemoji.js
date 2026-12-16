"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class CustomEmoji extends Model {
    static associate(models) {
      CustomEmoji.belongsTo(models.Media, {
        foreignKey: "mediaId",
        as: "mediaObject",
      });

      CustomEmoji.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "author",
        onDelete: "SET NULL",
      });

      CustomEmoji.belongsTo(models.EmojiPack, {
        foreignKey: "packId",
        as: "pack",
      });

      CustomEmoji.hasMany(models.MessageReaction, {
        foreignKey: "customEmojiId",
        as: "reactions",
      });
    }
  }

  CustomEmoji.init(
    {
      guid: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
      },
      name: {
        type: DataTypes.STRING(32),
        allowNull: false,
      },
      // 0 = instance-wide, any other value scopes the emoji to that server
      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      mediaId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      packId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },
      createdBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "CustomEmoji",
    },
  );
  return CustomEmoji;
};
