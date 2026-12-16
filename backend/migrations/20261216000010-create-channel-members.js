"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ChannelMembers")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ChannelMembers", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      channelId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Channels", key: "id" },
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
      role: {
        type: Sequelize.STRING(8),
        allowNull: false,
        defaultValue: "MEMBER",
        comment: "Role within group channel: ADMIN can manage members, MEMBER can only chat",
      },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      hiddenAt: { type: Sequelize.DATE(3) },
      clearedAt: { type: Sequelize.DATE(3) },
    });
    await queryInterface.addIndex("ChannelMembers", ["channelId", "role"], { name: "channel_member_role_idx" });
    await queryInterface.addIndex("ChannelMembers", ["userId"], { name: "channel_member_user_idx" });
    await queryInterface.addIndex("ChannelMembers", ["channelId", "userId"], {
      name: "channel_user_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ChannelMembers");
  },
};
