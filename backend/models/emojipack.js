"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class EmojiPack extends Model {
    static associate(models) {
      EmojiPack.hasMany(models.CustomEmoji, {
        foreignKey: "packId",
        as: "emojis",
      });

      EmojiPack.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "author",
        onDelete: "SET NULL",
      });
    }
  }

  EmojiPack.init(
    {
      guid: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
      },
      name: {
        type: DataTypes.STRING(64),
        allowNull: false,
      },
      // stable identifier used by per-user enable/disable preferences
      slug: {
        type: DataTypes.STRING(64),
        allowNull: false,
      },
      // 0 = instance-wide
      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      position: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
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
      modelName: "EmojiPack",
    },
  );
  return EmojiPack;
};
