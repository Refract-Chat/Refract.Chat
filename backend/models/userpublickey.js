"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class UserPublicKey extends Model {
    static associate(models) {
      UserPublicKey.belongsTo(models.User, { foreignKey: "userId", onDelete: "CASCADE" });
    }
  }
  UserPublicKey.init(
    {
      userId: { type: DataTypes.INTEGER, primaryKey: true, allowNull: false },
      version: { type: DataTypes.INTEGER, allowNull: false },
      userGuid: { type: DataTypes.STRING(256), allowNull: false },
      encryptionKey: { type: DataTypes.TEXT, allowNull: false },
      signingKey: { type: DataTypes.STRING(43), allowNull: false },
      pqSigningKey: { type: DataTypes.TEXT, allowNull: false },
      signature: { type: DataTypes.JSON, allowNull: false },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    { sequelize, modelName: "UserPublicKey" },
  );
  return UserPublicKey;
};
