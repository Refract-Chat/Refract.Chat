"use strict";
const { Model } = require("sequelize");

/** Someone holding a badge. */
module.exports = (sequelize, DataTypes) => {
  class UserBadge extends Model {
    static associate(models) {
      UserBadge.belongsTo(models.Badge, {
        foreignKey: "badgeId",
        as: "badge",
        constraints: false,
      });

      UserBadge.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
        constraints: false,
      });

      UserBadge.belongsTo(models.User, {
        foreignKey: "assignedBy",
        as: "assigner",
        constraints: false,
      });
    }
  }

  UserBadge.init(
    {
      badgeId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      // copied from the badge, so a server's badges can be found without a join
      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      assignedBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      reason: {
        type: DataTypes.STRING(190),
        allowNull: true,
      },

      // the holder chose not to show it
      hidden: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // earned through the badge's auto-assign rule; assignedBy is then null
      auto: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // when a client showed the holder the "badge unlocked" popup; null until then
      seenAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "UserBadge",
      indexes: [{ unique: true, fields: ["badgeId", "userId"] }],
    },
  );

  return UserBadge;
};
