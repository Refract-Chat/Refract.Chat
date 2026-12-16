"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ModerationNotices")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ModerationNotices", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      userId: { type: Sequelize.INTEGER, allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false },
      action: { type: Sequelize.STRING(16), allowNull: false },
      serverName: { type: Sequelize.STRING(100), allowNull: false },
      channelName: { type: Sequelize.STRING(100) },
      message: { type: Sequelize.TEXT, allowNull: false },
      expiresAt: { type: Sequelize.DATE(3) },
      acknowledgedAt: { type: Sequelize.DATE(3) },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("ModerationNotices", ["userId", "acknowledgedAt"], {
      name: "moderation_notice_unread",
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ModerationNotices");
  },
};
