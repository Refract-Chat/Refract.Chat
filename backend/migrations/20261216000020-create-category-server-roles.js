"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("CategoryServerRoles")) return; // made by the migrations before the baseline
    await queryInterface.createTable("CategoryServerRoles", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false },
      categoryId: { type: Sequelize.INTEGER, allowNull: false },
      roleId: { type: Sequelize.INTEGER, allowNull: false },
      allowPermissionMask: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "0" },
      denyPermissionMask: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "0" },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("CategoryServerRoles", ["serverId"], { name: "category_server_role_server" });
    await queryInterface.addIndex("CategoryServerRoles", ["categoryId", "roleId"], {
      name: "category_server_role_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("CategoryServerRoles");
  },
};
