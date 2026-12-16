"use strict";
const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class ModerationNotice extends Model {
    static associate(models) {
      ModerationNotice.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
      });
    }
  }

  ModerationNotice.init(
    {
      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      // timeout | voice_kick | ban
      action: {
        type: DataTypes.STRING(16),
        allowNull: false,
      },

      serverName: {
        type: DataTypes.STRING(100),
        allowNull: false,
      },

      channelName: {
        type: DataTypes.STRING(100),
        allowNull: true,
      },

      message: {
        type: DataTypes.TEXT,
        allowNull: false,
      },

      expiresAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      // null until the user has read it
      acknowledgedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ModerationNotice",
    },
  );

  return ModerationNotice;
};
