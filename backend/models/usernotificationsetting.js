"use strict";
const { Model } = require("sequelize");

/**
 * One user's notification settings for a server, or for one of its channels
 * when `channelId` is set. A row exists only while something is away from its
 * default.
 */
module.exports = (sequelize, DataTypes) => {
  class UserNotificationSetting extends Model {
    static associate(models) {
      UserNotificationSetting.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
      });

      // channelId 0 is the server row, so it cannot carry a constraint
      UserNotificationSetting.belongsTo(models.Channel, {
        foreignKey: "channelId",
        as: "channel",
        constraints: false,
      });

      UserNotificationSetting.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
        constraints: false,
      });
    }
  }

  UserNotificationSetting.init(
    {
      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      // 0 for the server's own settings
      channelId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      muted: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // null while muted means until turned off
      mutedUntil: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      // all | mentions | nothing; null is the default, or on a channel the server's
      level: {
        type: DataTypes.STRING(16),
        allowNull: true,
      },

      // server rows only
      suppressEveryone: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      suppressRoles: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "UserNotificationSetting",
      indexes: [
        { unique: true, fields: ["userId", "serverId", "channelId"], name: "user_notification_setting_unique" },
        { fields: ["serverId", "channelId"], name: "user_notification_setting_target" },
      ],
    },
  );

  return UserNotificationSetting;
};
