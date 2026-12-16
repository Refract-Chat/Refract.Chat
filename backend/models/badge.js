"use strict";
const { Model } = require("sequelize");

/**
 * A badge people can be given, shown on their profile.
 *
 * `serverId` 0 is an instance badge, made by instance admins and shown
 * everywhere; any other value is that server's badge, made by its members
 * with `manage_badges` and shown only to people in the server.
 *
 * Instance badges can also be given out automatically: while `autoAssign` is
 * on, anyone who meets `autoRule` (an `IBadgeRule` from the sdk) gets it.
 */
module.exports = (sequelize, DataTypes) => {
  class Badge extends Model {
    static associate(models) {
      Badge.belongsTo(models.Media, {
        foreignKey: "icon",
        as: "iconMedia",
        constraints: false,
      });

      // a creator's account going away must not take their badges with it
      Badge.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "creator",
        constraints: false,
      });

      Badge.hasMany(models.UserBadge, {
        foreignKey: "badgeId",
        as: "holders",
        constraints: false,
      });
    }
  }

  Badge.init(
    {
      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      name: {
        type: DataTypes.STRING(32),
        allowNull: false,
      },

      description: {
        type: DataTypes.STRING(190),
        allowNull: true,
      },

      // media of type badge_icon
      icon: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      // a unicode emoji shown when there is no icon
      emoji: {
        type: DataTypes.STRING(32),
        allowNull: true,
      },

      // #rrggbb, for the badge's ring or tooltip accent
      color: {
        type: DataTypes.STRING(7),
        allowNull: true,
      },

      createdBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      autoAssign: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // kept while autoAssign is off, so it can be switched back on as it was
      autoRule: {
        type: DataTypes.JSON,
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "Badge",
    },
  );

  return Badge;
};
