"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class Friendship extends Model {
    static associate(models) {
      Friendship.belongsTo(models.User, {
        foreignKey: "initiatorId",
        as: "initiator",
      });

      Friendship.belongsTo(models.User, {
        foreignKey: "recipientId",
        as: "recipient",
      });
    }
  }
  Friendship.init(
    {
      // named by the instance of whoever asked, and the same on the other's instance
      guid: {
        type: DataTypes.STRING(320),
        allowNull: true,
        unique: true,
      },

      initiatorId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        // references: {
        //   model: "Users",
        //   key: "id",
        // },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      recipientId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        // references: {
        //   model: "Users",
        //   key: "id",
        // },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      status: {
        type: DataTypes.STRING(8),
        allowNull: false,
        defaultValue: "PENDING",
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "Friendship",
    },
  );
  return Friendship;
};
