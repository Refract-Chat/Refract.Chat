"use strict";
const { Model } = require("sequelize");

/**
 * A recipient-bound server invitation, authoritative here or mirrored from
 * its server's owner. Terminal outcomes remain available for retries/history.
 */
module.exports = (sequelize, DataTypes) => {
  class ServerInvite extends Model {
    static associate(models) {
      ServerInvite.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
      });

      ServerInvite.belongsTo(models.User, {
        foreignKey: "inviterId",
        as: "inviter",
      });

      ServerInvite.belongsTo(models.User, {
        foreignKey: "inviteeId",
        as: "invitee",
      });

      ServerInvite.belongsTo(models.Message, {
        foreignKey: "messageId",
        as: "message",
      });
    }
  }

  ServerInvite.init(
    {
      guid: { type: DataTypes.STRING(320), allowNull: true, unique: true },
      requestId: { type: DataTypes.STRING(320), allowNull: true, unique: true },
      instanceId: { type: DataTypes.INTEGER, allowNull: true },
      status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "pending" },
      remoteVersion: { type: DataTypes.DATE(3), allowNull: true },
      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      inviterId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      inviteeId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      messageId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerInvite",
      indexes: [
        { fields: ["serverId", "inviteeId", "inviterId", "status"], name: "server_invite_pending" },
        { fields: ["inviteeId"], name: "server_invite_invitee" },
        { fields: ["messageId"], name: "server_invite_message" },
      ],
    },
  );

  return ServerInvite;
};
