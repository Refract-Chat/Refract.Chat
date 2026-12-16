"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class ServerRole extends Model {
    static associate(models) {
      ServerRole.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
      });

      ServerRole.hasMany(models.ServerMemberRole, {
        foreignKey: "roleId",
        as: "members",
      });

      ServerRole.hasMany(models.ChannelServerRole, {
        foreignKey: "roleId",
        as: "channelPermissions",
      });
    }
  }
  ServerRole.init(
    {
      // names it to other instances that mirror the server
      guid: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
      },

      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      name: {
        type: DataTypes.STRING(64),
        allowNull: false,
      },

      color: {
        type: DataTypes.STRING(7),
        allowNull: true,
      },

      serverPermissionMask: {
        type: DataTypes.STRING(16),
        allowNull: true,
        defaultValue: "0",
      },

      defaultChannelPermissionMask: {
        type: DataTypes.STRING(16),
        allowNull: true,
        defaultValue: "0",
      },

      position: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      // owner | admin | moderator | member | guest for the standard roles every
      // server starts with, null for roles people create
      systemKey: {
        type: DataTypes.STRING(16),
        allowNull: true,
        defaultValue: null,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerRole",
    },
  );
  return ServerRole;
};
