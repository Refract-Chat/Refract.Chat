"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class ChannelPin extends Model {
    static associate(models) {
      ChannelPin.belongsTo(models.Channel, {
        foreignKey: "channelId",
        as: "channel",
      });

      ChannelPin.belongsTo(models.Message, {
        foreignKey: "messageId",
        as: "message",
      });

      ChannelPin.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "pinnedBy",
        onDelete: "SET NULL",
      });
    }
  }

  ChannelPin.init(
    {
      channelId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },
      messageId: {
        type: DataTypes.INTEGER,
        allowNull: false,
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
      modelName: "ChannelPin",
    },
  );
  return ChannelPin;
};
