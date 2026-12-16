"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class UserToken extends Model {
    static associate(models) {
      UserToken.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
      });
    }
  }
  UserToken.init(
    {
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

      guid: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
      },

      tokenHash: {
        type: DataTypes.STRING(128),
        allowNull: false,
        unique: true,
      },

      tokenType: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: "SESSION",
      },

      expiresAt: {
        type: DataTypes.DATE(3),
        allowNull: false,
      },

      lastUsedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      deviceInfo: {
        type: DataTypes.TEXT("medium"),
        allowNull: true,
      },

      // on a SESSION token, the guid of the sign-in (REFRESH token) it was made from
      parentGuid: {
        type: DataTypes.STRING(320),
        allowNull: true,
      },

      // on a REFRESH token, the token its last rotation replaced and when: a retry with that one is
      // answered for a few minutes, and any later use of it ends the sign-in
      previousTokenHash: {
        type: DataTypes.STRING(128),
        allowNull: true,
      },
      rotatedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      // the address the token was last used from
      lastIp: {
        type: DataTypes.STRING(64),
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "UserToken",
      indexes: [{ fields: ["parentGuid"], name: "user_token_parent" }],
      defaultScope: {
        attributes: { exclude: ["tokenHash", "previousTokenHash"] },
      },
      scopes: {
        withHash: {
          attributes: {},
        },
      },
    },
  );
  return UserToken;
};
