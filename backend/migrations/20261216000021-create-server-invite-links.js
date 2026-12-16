"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ServerInviteLinks")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ServerInviteLinks", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false },
      code: { type: Sequelize.STRING(32), allowNull: false },
      createdBy: { type: Sequelize.INTEGER },
      expiresAt: { type: Sequelize.DATE(3) },
      maxUses: { type: Sequelize.INTEGER },
      uses: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("ServerInviteLinks", ["code"], { name: "server_invite_link_code", unique: true });
    await queryInterface.addIndex("ServerInviteLinks", ["serverId"], { name: "server_invite_link_server" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ServerInviteLinks");
  },
};
