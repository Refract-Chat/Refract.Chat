"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ServerBots")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ServerBots", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      guid: { type: Sequelize.STRING(320), allowNull: false, unique: true },
      serverId: { type: Sequelize.INTEGER, allowNull: false },
      userId: { type: Sequelize.INTEGER, allowNull: false, unique: true },
      createdBy: { type: Sequelize.INTEGER, allowNull: false },
      authorizedBy: { type: Sequelize.INTEGER, allowNull: false },
      name: { type: Sequelize.STRING(32), allowNull: false },
      description: { type: Sequelize.STRING(500) },
      serverPermissionMask: { type: Sequelize.STRING(64), allowNull: false, defaultValue: "0" },
      channelPermissionMask: { type: Sequelize.STRING(64), allowNull: false, defaultValue: "0" },
      enabled: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      deletedAt: { type: Sequelize.DATE(3) },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("ServerBots", ["serverId", "createdBy"], { name: "server_bots_creator" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ServerBots");
  },
};
