"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("Channels")) return; // made by the migrations before the baseline
    await queryInterface.createTable("Channels", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      guid: { type: Sequelize.STRING(320), allowNull: false, unique: true },
      createdBy: { type: Sequelize.INTEGER },
      type: { type: Sequelize.STRING(16) },
      serverId: {
        type: Sequelize.INTEGER,
        references: { model: "Servers", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      categoryId: {
        type: Sequelize.INTEGER,
        references: { model: "ChannelCategories", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      name: { type: Sequelize.STRING(128) },
      position: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
        comment: "channel order within category",
      },
      description: { type: Sequelize.TEXT },
      config: { type: Sequelize.TEXT("medium") },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      isPrivate: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      slowModeSeconds: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      userLimit: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      syncedWithCategory: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      instanceId: { type: Sequelize.INTEGER },
      remoteSyncedAt: { type: Sequelize.DATE(3) },
      remoteVersion: { type: Sequelize.DATE(3) },
      isNsfw: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
    });
    await queryInterface.addIndex("Channels", ["instanceId"], { name: "channels_instance_id" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("Channels");
  },
};
