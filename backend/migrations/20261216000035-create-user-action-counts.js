"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("UserActionCounts")) return; // made by the migrations before the baseline
    await queryInterface.createTable("UserActionCounts", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      userId: { type: Sequelize.INTEGER, allowNull: false },
      action: { type: Sequelize.STRING(32), allowNull: false },
      count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("UserActionCounts", ["userId", "action"], {
      name: "user_action_count_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserActionCounts");
  },
};
