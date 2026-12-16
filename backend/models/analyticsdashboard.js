"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class AnalyticsDashboard extends Model {
    static associate(models) {
      AnalyticsDashboard.belongsTo(models.User, { foreignKey: "userId", onDelete: "CASCADE" });
    }
  }
  AnalyticsDashboard.init(
    {
      userId: { type: DataTypes.INTEGER, primaryKey: true },
      range: { type: DataTypes.STRING(4), allowNull: false, defaultValue: "24h" },
      widgets: { type: DataTypes.JSON, allowNull: false },
      chartStyle: { type: DataTypes.STRING(8), allowNull: false, defaultValue: "area" },
      autoRefresh: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    { sequelize, modelName: "AnalyticsDashboard" },
  );
  return AnalyticsDashboard;
};
