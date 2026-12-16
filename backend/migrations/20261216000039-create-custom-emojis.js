"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("CustomEmojis")) return; // made by the migrations before the baseline
    await queryInterface.createTable("CustomEmojis", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      guid: { type: Sequelize.STRING(320), allowNull: false, unique: true },
      name: { type: Sequelize.STRING(32), allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      mediaId: { type: Sequelize.INTEGER, allowNull: false },
      createdBy: { type: Sequelize.INTEGER },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      packId: { type: Sequelize.INTEGER },
    });
    await queryInterface.addIndex("CustomEmojis", ["packId"], { name: "custom_emoji_pack" });
    await queryInterface.addIndex("CustomEmojis", ["serverId", "name"], {
      name: "custom_emoji_scope_name_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("CustomEmojis");
  },
};
