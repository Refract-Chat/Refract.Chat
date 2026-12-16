"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ServerBans")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ServerBans", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false },
      userId: { type: Sequelize.INTEGER, allowNull: false },
      bannedBy: { type: Sequelize.INTEGER },
      reason: { type: Sequelize.TEXT },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      note: { type: Sequelize.TEXT },
      noteUpdatedBy: { type: Sequelize.INTEGER },
      noteUpdatedAt: { type: Sequelize.DATE(3) },
      expiresAt: { type: Sequelize.DATE(3) },
    });
    await queryInterface.addIndex("ServerBans", ["serverId", "userId"], { name: "server_ban_unique", unique: true });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ServerBans");
  },
};
