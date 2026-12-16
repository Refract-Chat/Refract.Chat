"use strict";
const { Model } = require("sequelize");

/**
 * A role's allow and deny for a category, laid out like ChannelServerRole.
 * Channels synced with the category are given copies of these; on a private
 * category the rows are also its access list.
 */
module.exports = (sequelize, DataTypes) => {
  class CategoryServerRole extends Model {
    static associate(models) {
      CategoryServerRole.belongsTo(models.ChannelCategory, {
        foreignKey: "categoryId",
        as: "category",
      });

      CategoryServerRole.belongsTo(models.ServerRole, {
        foreignKey: "roleId",
        as: "role",
      });

      CategoryServerRole.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
      });
    }
  }

  CategoryServerRole.init(
    {
      categoryId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      roleId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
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
      modelName: "CategoryServerRole",
      indexes: [{ unique: true, fields: ["categoryId", "roleId"], name: "category_server_role_unique" }],
    },
  );

  return CategoryServerRole;
};
