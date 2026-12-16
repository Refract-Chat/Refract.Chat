"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("Servers")) return; // made by the migrations before the baseline
    await queryInterface.createTable("Servers", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      guid: { type: Sequelize.STRING(320), allowNull: false, unique: true },
      createdBy: { type: Sequelize.INTEGER },
      name: { type: Sequelize.STRING(128), allowNull: false },
      description: { type: Sequelize.TEXT },
      icon: { type: Sequelize.INTEGER },
      banner: { type: Sequelize.INTEGER },
      color: { type: Sequelize.STRING(7), comment: "hex color for server icon" },
      defaultRoleId: { type: Sequelize.INTEGER, comment: "default role assigned to new members joining this server" },
      config: { type: Sequelize.TEXT("medium") },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      instanceId: { type: Sequelize.INTEGER },
      remoteSyncedAt: { type: Sequelize.DATE(3) },
      remoteVersion: { type: Sequelize.DATE(3) },
      soundboardUncategorizedPosition: { type: Sequelize.INTEGER },
    });
    await queryInterface.addIndex("Servers", ["instanceId"], { name: "servers_instance_id" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("Servers");
  },
};
