"use strict";
const { Model } = require("sequelize");

// One instance setting that differs from its default in CONFIG_KEYS (SDK).
module.exports = (sequelize, DataTypes) => {
  class ConfigValue extends Model {}
  ConfigValue.init(
    {
      key: { type: DataTypes.STRING(191), primaryKey: true },
      // JSON text, or a value sealed with the instance key when the key is secret
      value: { type: DataTypes.TEXT, allowNull: false },
      updatedBy: { type: DataTypes.INTEGER, allowNull: true },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    { sequelize, modelName: "ConfigValue" },
  );
  return ConfigValue;
};
