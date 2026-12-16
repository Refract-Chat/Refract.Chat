"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class ServerMember extends Model {
    static associate(models) {
      ServerMember.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
      });

      ServerMember.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
      });

      ServerMember.hasMany(models.ServerMemberRole, {
        foreignKey: "serverMemberId",
        as: "roles",
      });
    }
  }
  ServerMember.init(
    {
      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        // references: {
        //   model: "Servers",
        //   key: "id",
        // },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        // references: {
        //   model: "Users",
        //   key: "id",
        // },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      nickname: {
        type: DataTypes.STRING(64),
        allowNull: true,
      },

      // while this is in the future the member cannot send, react or join voice
      timeoutUntil: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerMember",
      indexes: [{ unique: true, fields: ["serverId", "userId"], name: "server_user_unique" }],
    },
  );
  return ServerMember;
};
