"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("Medias")) return; // made by the migrations before the baseline
    await queryInterface.createTable("Medias", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      guid: { type: Sequelize.STRING(320), allowNull: false },
      status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "pending" },
      createdBy: { type: Sequelize.INTEGER },
      mediaType: { type: Sequelize.STRING(32) },
      mediaSize: { type: Sequelize.INTEGER },
      fileName: { type: Sequelize.STRING(128) },
      extension: { type: Sequelize.STRING(16) },
      storageUrl: { type: Sequelize.TEXT },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      botChannelId: { type: Sequelize.INTEGER },
      storageKey: { type: Sequelize.STRING(256), allowNull: false },
      instanceId: { type: Sequelize.INTEGER },
      cachedAt: { type: Sequelize.DATE(3) },
      lastAccessedAt: { type: Sequelize.DATE(3) },
    });
    await queryInterface.addIndex("Medias", ["guid"], { name: "medias_guid_unique", unique: true });
    await queryInterface.addIndex("Medias", ["instanceId", "cachedAt", "lastAccessedAt"], {
      name: "medias_remote_cache",
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("Medias");
  },
};
