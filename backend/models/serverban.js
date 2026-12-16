"use strict";
const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class ServerBan extends Model {
    static associate(models) {
      ServerBan.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
      });

      ServerBan.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
      });

      // no FK constraints: a moderator's account going away must not take the ban with it
      ServerBan.belongsTo(models.User, {
        foreignKey: "bannedBy",
        as: "banner",
        constraints: false,
      });

      ServerBan.belongsTo(models.User, {
        foreignKey: "noteUpdatedBy",
        as: "noteAuthor",
        constraints: false,
      });
    }
  }

  ServerBan.init(
    {
      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      bannedBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      // the message the banned user was sent with it
      reason: {
        type: DataTypes.TEXT,
        allowNull: true,
      },

      // for moderators only; the banned user never sees it
      note: {
        type: DataTypes.TEXT,
        allowNull: true,
      },

      noteUpdatedBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      noteUpdatedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      // when a temporary ban lifts; null is permanent
      expiresAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerBan",
      indexes: [{ unique: true, fields: ["serverId", "userId"], name: "server_ban_unique" }],
    },
  );

  return ServerBan;
};
