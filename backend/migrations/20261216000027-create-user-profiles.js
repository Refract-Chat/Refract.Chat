"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("UserProfiles")) return; // made by the migrations before the baseline
    await queryInterface.createTable("UserProfiles", {
      userId: { type: Sequelize.INTEGER, primaryKey: true, allowNull: false },
      pronouns: { type: Sequelize.STRING(40) },
      bio: { type: Sequelize.TEXT },
      primaryColor: { type: Sequelize.STRING(7) },
      accentColor: { type: Sequelize.STRING(7) },
      customCss: { type: Sequelize.TEXT("medium") },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserProfiles");
  },
};
