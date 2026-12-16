"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ServerRoles")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ServerRoles", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Servers", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      name: { type: Sequelize.STRING(64), allowNull: false },
      color: { type: Sequelize.STRING(7) },
      serverPermissionMask: {
        type: Sequelize.STRING(16),
        defaultValue: "0",
        comment: "BITMASK of server permissions (hex string)",
      },
      defaultChannelPermissionMask: {
        type: Sequelize.STRING(16),
        defaultValue: "0",
        comment: "BITMASK of default channel permissions for this role (hex string)",
      },
      position: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
        comment: "Role hierarchy position, higher = more powerful",
      },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      systemKey: { type: Sequelize.STRING(16) },
      guid: { type: Sequelize.STRING(320), allowNull: false },
    });
    await queryInterface.addIndex("ServerRoles", ["guid"], { name: "server_roles_guid_unique", unique: true });
    await queryInterface.addIndex("ServerRoles", ["serverId", "name"], { name: "server_role_name", unique: true });
    await queryInterface.addIndex("ServerRoles", ["serverId", "position"], { name: "server_role_position" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ServerRoles");
  },
};
