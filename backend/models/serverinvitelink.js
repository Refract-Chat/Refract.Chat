"use strict";
const { Model } = require("sequelize");

/**
 * A code anyone signed in can join a server with, until it expires or has been
 * used `maxUses` times. Unlike a ServerInvite it is not addressed to anyone.
 */
module.exports = (sequelize, DataTypes) => {
  class ServerInviteLink extends Model {
    static associate(models) {
      ServerInviteLink.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
      });

      // no constraint: a link outlives its maker's account
      ServerInviteLink.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "creator",
        constraints: false,
      });
    }
  }

  ServerInviteLink.init(
    {
      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      code: {
        type: DataTypes.STRING(32),
        allowNull: false,
      },

      createdBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      // null never expires
      expiresAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      // null for no limit
      maxUses: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      uses: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerInviteLink",
      indexes: [
        { unique: true, fields: ["code"], name: "server_invite_link_code" },
        { fields: ["serverId"], name: "server_invite_link_server" },
      ],
    },
  );

  return ServerInviteLink;
};
