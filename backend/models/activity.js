"use strict";
const { Model } = require("sequelize");

/**
 * A web app in the instance's catalog, which a call can open together. The
 * page runs in a sandboxed frame on its own origin; see website/src/docs/extend/activities.md.
 */
module.exports = (sequelize, DataTypes) => {
  class Activity extends Model {
    static associate(models) {
      // an admin's account going away must not take the catalog with it
      Activity.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "creator",
        constraints: false,
      });
    }
  }

  Activity.init(
    {
      name: {
        type: DataTypes.STRING(48),
        allowNull: false,
      },

      // https, on an origin other than the instance's own
      url: {
        type: DataTypes.STRING(2048),
        allowNull: false,
      },

      description: {
        type: DataTypes.STRING(300),
        allowNull: true,
      },

      createdBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      // how many times an admin has refreshed it; each loads the page past caches
      revision: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "Activity",
    },
  );
  return Activity;
};
