"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ServerAuditLogs")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ServerAuditLogs", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false },
      actorId: { type: Sequelize.INTEGER },
      action: { type: Sequelize.STRING(40), allowNull: false },
      targetType: { type: Sequelize.STRING(16) },
      targetId: { type: Sequelize.INTEGER },
      targetName: { type: Sequelize.STRING(128) },
      details: { type: Sequelize.JSON },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("ServerAuditLogs", ["serverId", "action"], { name: "server_audit_log_action" });
    await queryInterface.addIndex("ServerAuditLogs", ["serverId", "id"], { name: "server_audit_log_server" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ServerAuditLogs");
  },
};
