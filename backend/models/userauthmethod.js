"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class UserAuthMethod extends Model {
    static associate(models) {
      UserAuthMethod.belongsTo(models.User, {
        as: "user",
        foreignKey: "userId",
      });

      UserAuthMethod.addScope("defaultScope", {
        include: [
          {
            model: models.User,
            as: "user",
          },
        ],
        attributes: { exclude: ["methodSecret"] },
      });

      UserAuthMethod.addScope("simpleScope", {
        attributes: { exclude: ["methodSecret"] },
      });

      UserAuthMethod.addScope("withSecret", {
        include: [
          {
            model: models.User,
            as: "user",
          },
        ],
        attributes: {},
      });
    }
  }
  UserAuthMethod.init(
    {
      userId: DataTypes.INTEGER,
      method: DataTypes.STRING,
      methodIdent: DataTypes.STRING,
      methodSecret: DataTypes.TEXT,
      methodData: DataTypes.TEXT,
      resetBlockedTill: DataTypes.DATE(3),
      emailVerified: {
        type: DataTypes.BOOLEAN,
        allowNull: true,
        defaultValue: null,
        comment: "email verification status (only used by email auth method)",
      },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "UserAuthMethod",
      // mirrors the unique keys in migrations/20261216000045-create-user-auth-methods.js; sync() builds the test database from here
      indexes: [
        { unique: true, fields: ["method", "methodIdent"], name: "user_auth_method_identity" },
        { unique: true, fields: ["userId", "method"], name: "user_auth_method_per_kind" },
      ],
      scopes: {
        noUser: { attributes: { exclude: ["methodSecret"] } }, // dont return user data
      },
    },
  );
  return UserAuthMethod;
};
