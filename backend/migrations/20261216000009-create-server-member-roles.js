"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ServerMemberRoles")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ServerMemberRoles", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        comment: "server reference for direct cascade delete",
        references: { model: "Servers", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        comment: "denormalized user id for direct cascade delete and efficient queries",
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      serverMemberId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        comment: "Reference to the server member",
        references: { model: "ServerMembers", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      roleId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        comment: "Role assigned to this member",
        references: { model: "ServerRoles", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("ServerMemberRoles", ["serverMemberId"], { name: "server_member_roles_member_idx" });
    await queryInterface.addIndex("ServerMemberRoles", ["roleId"], { name: "server_member_roles_role_idx" });
    await queryInterface.addIndex("ServerMemberRoles", ["serverId", "userId"], {
      name: "server_member_roles_user_idx",
    });
    await queryInterface.addIndex("ServerMemberRoles", ["serverMemberId", "roleId"], {
      name: "server_member_role_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ServerMemberRoles");
  },
};
