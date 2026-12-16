"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class ChannelServerRole extends Model {
    static associate(models) {
      ChannelServerRole.belongsTo(models.Channel, {
        foreignKey: "channelId",
        as: "channel",
      });

      ChannelServerRole.belongsTo(models.ServerRole, {
        foreignKey: "roleId",
        as: "role",
      });

      ChannelServerRole.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
      });
    }
  }
  ChannelServerRole.init(
    {
      channelId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      roleId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      allowPermissionMask: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: "0",
      },

      denyPermissionMask: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: "0",
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ChannelServerRole",
    },
  );
  return ChannelServerRole;
};
