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
      slots: { type: DataTypes.JSON, allowNull: false },
      contents: { type: DataTypes.JSON, allowNull: false },
      signature: { type: DataTypes.JSON, allowNull: false },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    { sequelize, modelName: "UserVault" },
  );
  return UserVault;
};
