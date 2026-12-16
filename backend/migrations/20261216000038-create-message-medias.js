"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("MessageMedias")) return; // made by the migrations before the baseline
    await queryInterface.createTable("MessageMedias", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      messageId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Messages", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      mediaId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Medias", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("MessageMedias", ["messageId", "mediaId"], {
      name: "message_media_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("MessageMedias");
  },
};
