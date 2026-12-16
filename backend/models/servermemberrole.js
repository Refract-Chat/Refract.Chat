"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class ServerMemberRole extends Model {
    static associate(models) {
      ServerMemberRole.belongsTo(models.ServerMember, {
        foreignKey: "serverMemberId",
        as: "member",
      });

      ServerMemberRole.belongsTo(models.ServerRole, {
        foreignKey: "roleId",
        as: "role",
      });

      ServerMemberRole.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
      });

      ServerMemberRole.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
      });
    }
  }
  ServerMemberRole.init(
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

      serverMemberId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        // references: {
        //   model: "ServerMembers",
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

      roleId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        // references: {
        //   model: "ServerRoles",
        //   key: "id",
        // },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerMemberRole",
    },
  );
  return ServerMemberRole;
};
