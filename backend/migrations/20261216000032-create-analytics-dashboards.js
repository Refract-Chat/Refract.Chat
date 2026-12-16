"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("AnalyticsDashboards")) return; // made by the migrations before the baseline
    await queryInterface.createTable("AnalyticsDashboards", {
      userId: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      range: { type: Sequelize.STRING(4), allowNull: false, defaultValue: "24h" },
      widgets: { type: Sequelize.JSON, allowNull: false },
      chartStyle: { type: Sequelize.STRING(8), allowNull: false, defaultValue: "area" },
      autoRefresh: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("AnalyticsDashboards");
  },
};
