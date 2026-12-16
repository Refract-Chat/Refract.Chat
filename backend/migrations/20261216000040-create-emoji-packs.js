"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("EmojiPacks")) return; // made by the migrations before the baseline
    await queryInterface.createTable("EmojiPacks", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      guid: { type: Sequelize.STRING(320), allowNull: false, unique: true },
      name: { type: Sequelize.STRING(64), allowNull: false },
      slug: { type: Sequelize.STRING(64), allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      position: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      createdBy: { type: Sequelize.INTEGER },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("EmojiPacks", ["serverId", "slug"], {
      name: "emoji_pack_scope_slug_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("EmojiPacks");
  },
};
