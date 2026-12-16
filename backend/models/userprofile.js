"use strict";
const { Model } = require("sequelize");

/**
 * The parts of a profile only its full view needs: pronouns, bio, theme
 * colours and custom CSS. One row per user who has set any of them, keyed by
 * the user. Kept off `Users` so member lists never load the CSS.
 */
module.exports = (sequelize, DataTypes) => {
  class UserProfile extends Model {
    static associate(models) {
      UserProfile.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
        constraints: false,
      });
    }
  }

  UserProfile.init(
    {
      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        primaryKey: true,
      },

      pronouns: {
        type: DataTypes.STRING(40),
        allowNull: true,
      },

      bio: {
        type: DataTypes.TEXT,
        allowNull: true,
      },

      // #rrggbb
      primaryColor: {
        type: DataTypes.STRING(7),
        allowNull: true,
      },

      accentColor: {
        type: DataTypes.STRING(7),
        allowNull: true,
      },

      // as written by the user and checked by the SDK's compileProfileCss;
      // every viewer's client scopes it again before applying it
      customCss: {
        type: DataTypes.TEXT("medium"),
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "UserProfile",
    },
  );

  return UserProfile;
};
