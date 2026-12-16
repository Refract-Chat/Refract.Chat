"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class ChannelRead extends Model {
    static associate(models) {
      ChannelRead.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
      });

      ChannelRead.belongsTo(models.Channel, {
        foreignKey: "channelId",
        as: "channel",
      });
    }
  }

  ChannelRead.init(
    {
      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      channelId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      lastReadAt: {
        type: DataTypes.DATE(3),
        allowNull: false,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ChannelRead",
    },
  );

  return ChannelRead;
};
