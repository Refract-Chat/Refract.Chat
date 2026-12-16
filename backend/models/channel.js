"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class Channel extends Model {
    static associate(models) {
      Channel.belongsTo(models.Instance, { as: "instance", foreignKey: "instanceId", constraints: false });

      Channel.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "creator",
      });

      Channel.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      });

      Channel.belongsTo(models.ChannelCategory, {
        foreignKey: "categoryId",
        as: "category",
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      });

      Channel.hasMany(models.Message, {
        foreignKey: "channelId",
        as: "messages",
      });

      Channel.hasMany(models.ChannelMember, {
        foreignKey: "channelId",
        as: "members",
      });

      Channel.hasMany(models.ChannelPin, {
        foreignKey: "channelId",
        as: "pins",
      });

      Channel.hasMany(models.ChannelServerRole, {
        foreignKey: "channelId",
        as: "rolePermissions",
      });
    }
  }
  Channel.init(
    {
      guid: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
      },

      type: DataTypes.STRING(16),
      serverId: DataTypes.INTEGER,
      categoryId: DataTypes.INTEGER,

      name: {
        type: DataTypes.STRING(128),
        allowNull: true,
      },

      description: {
        type: DataTypes.TEXT,
        allowNull: true,
      },

      position: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      config: {
        type: DataTypes.TEXT("medium"),
        allowNull: true,
      },

      // server channels only: role defaults do not apply, so only roles with an
      // entry in ChannelServerRoles (and the owner and admins) can see it
      isPrivate: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // text channels: seconds each member waits between messages; 0 is off
      slowModeSeconds: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      isNsfw: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // voice channels: how many can be in the call; 0 is no limit
      userLimit: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      // who can see it and each role's overrides follow its category's
      syncedWithCategory: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      createdBy: {
        type: DataTypes.INTEGER,
      },

      // set when another instance owns this and it is a copy: that instance's id,
      // when the copy was last brought up to date, and as of which of its versions
      instanceId: {
        type: DataTypes.INTEGER,
        allowNull: true,
        defaultValue: null,
      },
      remoteSyncedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        defaultValue: null,
      },
      remoteVersion: {
        type: DataTypes.DATE(3),
        allowNull: true,
        defaultValue: null,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "Channel",
    },
  );
  return Channel;
};
