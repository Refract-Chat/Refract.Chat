"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ChannelCategories")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ChannelCategories", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Servers", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      name: { type: Sequelize.STRING(64), allowNull: false },
      position: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0, comment: "category order in server" },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      isPrivate: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      guid: { type: Sequelize.STRING(320), allowNull: false },
    });
    await queryInterface.addIndex("ChannelCategories", ["guid"], {
      name: "channel_categories_guid_unique",
      unique: true,
    });
    await queryInterface.addIndex("ChannelCategories", ["serverId", "position"], { name: "channel_category_position" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ChannelCategories");
  },
};
