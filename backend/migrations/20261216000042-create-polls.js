"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("Polls")) return; // made by the migrations before the baseline
    await queryInterface.createTable("Polls", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      messageId: { type: Sequelize.INTEGER, allowNull: false, unique: true },
      channelId: { type: Sequelize.INTEGER, allowNull: false },
      createdBy: { type: Sequelize.INTEGER },
      question: { type: Sequelize.STRING(300), allowNull: false },
      options: { type: Sequelize.JSON, allowNull: false },
      allowMultiple: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      chartType: { type: Sequelize.STRING(8), allowNull: false, defaultValue: "bar" },
      endsAt: { type: Sequelize.DATE(3), allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("Polls", ["channelId"], { name: "polls_channel_id" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("Polls");
  },
};
