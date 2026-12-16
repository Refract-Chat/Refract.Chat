"use strict";
const { Model } = require("sequelize");

/**
 * How many times someone has done something that auto-assigned badges count,
 * such as sending a /buzz. `action` is one of BADGE_ACTIONS from the sdk.
 *
 * Only actions an enabled rule asks about are counted, so counting starts
 * when the first rule that needs it is switched on. `createdAt` is the first
 * counted time and `updatedAt` the latest.
 */
module.exports = (sequelize, DataTypes) => {
  class UserActionCount extends Model {}

  UserActionCount.init(
    {
      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      action: {
        type: DataTypes.STRING(32),
        allowNull: false,
      },

      count: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "UserActionCount",
      indexes: [{ unique: true, fields: ["userId", "action"] }],
    },
  );

  return UserActionCount;
};
