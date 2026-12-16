"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ChannelReads")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ChannelReads", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      channelId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Channels", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      lastReadAt: { type: Sequelize.DATE(3), allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("ChannelReads", ["channelId"], { name: "channel_reads_channel_id" });
    await queryInterface.addIndex("ChannelReads", ["userId"], { name: "channel_reads_user_id" });
    await queryInterface.addIndex("ChannelReads", ["userId", "channelId"], {
      name: "channel_read_unique_user_channel",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ChannelReads");
  },
};
