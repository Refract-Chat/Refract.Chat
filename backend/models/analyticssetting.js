"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class AnalyticsSetting extends Model {}
  AnalyticsSetting.init(
    {
      id: { type: DataTypes.INTEGER, primaryKey: true },
      ...Object.fromEntries(
        ["enabled", "activity", "connections", "regions", "serverMetrics", "profiles"].map((key) => [
          key,
          { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
        ]),
      ),
      retentionDays: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 30 },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    { sequelize, modelName: "AnalyticsSetting" },
  );
  return AnalyticsSetting;
};
