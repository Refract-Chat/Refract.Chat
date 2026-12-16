"use strict";
const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class ServerBot extends Model {
    static associate(models) {
      // Tombstones outlive server membership and preserve the bot identity.
      ServerBot.belongsTo(models.User, { as: "user", foreignKey: "userId", constraints: false });
      ServerBot.belongsTo(models.Server, { as: "server", foreignKey: "serverId", constraints: false });
    }
  }
  ServerBot.init(
    {
      guid: { type: DataTypes.STRING(320), allowNull: false, unique: true },
      serverId: { type: DataTypes.INTEGER, allowNull: false },
      userId: { type: DataTypes.INTEGER, allowNull: false, unique: true },
      createdBy: { type: DataTypes.INTEGER, allowNull: false },
      authorizedBy: { type: DataTypes.INTEGER, allowNull: false },
      name: { type: DataTypes.STRING(32), allowNull: false },
      description: { type: DataTypes.STRING(500), allowNull: true },
      serverPermissionMask: { type: DataTypes.STRING(64), allowNull: false, defaultValue: "0" },
      channelPermissionMask: { type: DataTypes.STRING(64), allowNull: false, defaultValue: "0" },
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      deletedAt: { type: DataTypes.DATE(3), allowNull: true },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerBot",
      indexes: [{ fields: ["serverId", "createdBy"], name: "server_bots_creator" }],
    },
  );
  return ServerBot;
};
