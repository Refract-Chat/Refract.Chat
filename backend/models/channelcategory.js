"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class ChannelCategory extends Model {
    static associate(models) {
      ChannelCategory.belongsTo(models.Server, {
        foreignKey: "serverId",
        as: "server",
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      });

      ChannelCategory.hasMany(models.Channel, {
        foreignKey: "categoryId",
        as: "channels",
      });

      ChannelCategory.hasMany(models.CategoryServerRole, {
        foreignKey: "categoryId",
        as: "rolePermissions",
      });
    }
  }
  ChannelCategory.init(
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
      },

      name: {
        type: DataTypes.STRING(64),
        allowNull: false,
      },

      position: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      // like Channel.isPrivate, for the channels synced with it
      isPrivate: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ChannelCategory",
      tableName: "ChannelCategories",
      timestamps: true,
    },
  );
  return ChannelCategory;
};
