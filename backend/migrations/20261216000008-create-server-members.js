"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ServerMembers")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ServerMembers", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Servers", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      nickname: { type: Sequelize.STRING(64), comment: "Server-specific nickname override" },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      timeoutUntil: { type: Sequelize.DATE(3) },
    });
    await queryInterface.addIndex("ServerMembers", ["userId"], { name: "server_member_user_idx" });
    await queryInterface.addIndex("ServerMembers", ["serverId", "userId"], {
      name: "server_user_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ServerMembers");
  },
};
