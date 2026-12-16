"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("VoiceEnforcements")) return; // made by the migrations before the baseline
    await queryInterface.createTable("VoiceEnforcements", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      action: { type: Sequelize.STRING(16), allowNull: false },
      roomName: { type: Sequelize.STRING(320), allowNull: false },
      identity: { type: Sequelize.STRING(320) },
      tokenGuids: { type: Sequelize.TEXT },
      attempts: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      nextAttemptAt: { type: Sequelize.DATE(3), allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("VoiceEnforcements", ["nextAttemptAt"], {
      name: "voice_enforcements_next_attempt_at",
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("VoiceEnforcements");
  },
};
