"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("Instances")) return; // made by the migrations before the baseline
    await queryInterface.createTable("Instances", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      baseUrl: { type: Sequelize.STRING(320), allowNull: false, unique: true },
      livekitServerUrl: { type: Sequelize.STRING(320), allowNull: false, defaultValue: "" },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      publicKey: { type: Sequelize.TEXT },
      federationUrl: { type: Sequelize.STRING(512) },
      lastFetchedAt: { type: Sequelize.DATE(3) },
      lastSeenAt: { type: Sequelize.DATE(3) },
      lastErrorAt: { type: Sequelize.DATE(3) },
      trust: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "approved" },
      keyPinnedAt: { type: Sequelize.DATE(3) },
      pendingWellKnown: { type: Sequelize.TEXT },
      pendingKeySeenAt: { type: Sequelize.DATE(3) },
      rejectedPublicKey: { type: Sequelize.TEXT },
      status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "available" },
      unavailableSince: { type: Sequelize.DATE(3) },
      nextProbeAt: { type: Sequelize.DATE(3) },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("Instances");
  },
};
