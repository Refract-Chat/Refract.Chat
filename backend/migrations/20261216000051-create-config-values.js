"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ConfigValues")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ConfigValues", {
      key: { type: Sequelize.STRING(191), primaryKey: true, allowNull: false },
      value: { type: Sequelize.TEXT, allowNull: false },
      updatedBy: {
        type: Sequelize.INTEGER,
        references: { model: "Users", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ConfigValues");
  },
};
