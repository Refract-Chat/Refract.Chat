"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ServerSounds")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ServerSounds", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      guid: { type: Sequelize.STRING(320), allowNull: false, unique: true },
      serverId: { type: Sequelize.INTEGER, allowNull: false },
      name: { type: Sequelize.STRING(32), allowNull: false },
      emoji: { type: Sequelize.STRING(32) },
      mediaId: { type: Sequelize.INTEGER, allowNull: false },
      durationMs: { type: Sequelize.INTEGER, allowNull: false },
      volume: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 100 },
      createdBy: { type: Sequelize.INTEGER },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      categoryId: { type: Sequelize.INTEGER },
    });
    await queryInterface.addIndex("ServerSounds", ["serverId", "name"], {
      name: "server_sound_name_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ServerSounds");
  },
};
