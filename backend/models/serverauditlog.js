"use strict";
const { Model } = require("sequelize");

/**
 * Something done in a server, and who did it. Names are copied at the time, so
 * an entry about a deleted channel or role still says which it was.
 */
module.exports = (sequelize, DataTypes) => {
  class ServerAuditLog extends Model {
    static associate(models) {
      // no constraints: the log outlives the accounts in it
      ServerAuditLog.belongsTo(models.User, {
        foreignKey: "actorId",
        as: "actor",
        constraints: false,
      });

      ServerAuditLog.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
        constraints: false,
      });
    }
  }

  ServerAuditLog.init(
    {
      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      actorId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      action: {
        type: DataTypes.STRING(40),
        allowNull: false,
      },

      targetType: {
        type: DataTypes.STRING(16),
        allowNull: true,
      },

      targetId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      targetName: {
        type: DataTypes.STRING(128),
        allowNull: true,
      },

      details: {
        type: DataTypes.JSON,
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerAuditLog",
      indexes: [
        { fields: ["serverId", "id"], name: "server_audit_log_server" },
        { fields: ["serverId", "action"], name: "server_audit_log_action" },
      ],
    },
  );

  return ServerAuditLog;
};
