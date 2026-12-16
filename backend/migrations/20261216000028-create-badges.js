"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("Badges")) return; // made by the migrations before the baseline
    await queryInterface.createTable("Badges", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      name: { type: Sequelize.STRING(32), allowNull: false },
      description: { type: Sequelize.STRING(190) },
      icon: { type: Sequelize.INTEGER },
      emoji: { type: Sequelize.STRING(32) },
      color: { type: Sequelize.STRING(7) },
      createdBy: { type: Sequelize.INTEGER },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      autoAssign: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      autoRule: { type: Sequelize.JSON },
    });
    await queryInterface.addIndex("Badges", ["serverId", "name"], { name: "badge_scope_name_unique", unique: true });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("Badges");
  },
};
