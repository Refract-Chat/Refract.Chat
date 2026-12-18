"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class UserVault extends Model {
    static associate(models) {
      UserVault.belongsTo(models.User, { foreignKey: "userId", onDelete: "CASCADE" });
    }
  }
  UserVault.init(
    {
      userId: { type: DataTypes.INTEGER, primaryKey: true, allowNull: false },
      version: { type: DataTypes.INTEGER, allowNull: false },
      revision: { type: DataTypes.INTEGER, allowNull: false },
      encryptedVault: { type: DataTypes.JSON, allowNull: false },
      recoveryVault: { type: DataTypes.JSON, allowNull: false },
      recoveryPublicKey: { type: DataTypes.STRING(43), allowNull: false },
      signature: { type: DataTypes.STRING(86), allowNull: false },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    { sequelize, modelName: "UserVault" },
  );
  return UserVault;
};
