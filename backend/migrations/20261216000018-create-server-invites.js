"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ServerInvites")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ServerInvites", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false },
      inviterId: { type: Sequelize.INTEGER, allowNull: false },
      inviteeId: { type: Sequelize.INTEGER, allowNull: false },
      messageId: { type: Sequelize.INTEGER },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      guid: { type: Sequelize.STRING(320) },
      requestId: { type: Sequelize.STRING(320) },
      instanceId: { type: Sequelize.INTEGER },
      status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "pending" },
      remoteVersion: { type: Sequelize.DATE(3) },
    });
    await queryInterface.addIndex("ServerInvites", ["guid"], { name: "server_invite_guid", unique: true });
    await queryInterface.addIndex("ServerInvites", ["inviteeId"], { name: "server_invite_invitee" });
    await queryInterface.addIndex("ServerInvites", ["messageId"], { name: "server_invite_message" });
    await queryInterface.addIndex("ServerInvites", ["serverId", "inviteeId", "inviterId", "status"], {
      name: "server_invite_pending",
    });
    await queryInterface.addIndex("ServerInvites", ["requestId"], { name: "server_invite_request", unique: true });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ServerInvites");
  },
};
