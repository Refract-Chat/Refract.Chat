"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class MessageMedia extends Model {
    static associate(models) {
      MessageMedia.belongsTo(models.Message, {
        foreignKey: "messageId",
        as: "message",
      });

      MessageMedia.belongsTo(models.Media, {
        foreignKey: "mediaId",
        as: "media",
      });
    }
  }

  MessageMedia.init(
    {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: DataTypes.INTEGER,
      },
      messageId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      mediaId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "MessageMedia",
      tableName: "MessageMedias",
    },
  );
  return MessageMedia;
};
