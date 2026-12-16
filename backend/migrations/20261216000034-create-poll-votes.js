"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("PollVotes")) return; // made by the migrations before the baseline
    await queryInterface.createTable("PollVotes", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      pollId: { type: Sequelize.INTEGER, allowNull: false },
      channelId: { type: Sequelize.INTEGER, allowNull: false },
      userId: { type: Sequelize.INTEGER, allowNull: false },
      optionId: { type: Sequelize.INTEGER, allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("PollVotes", ["channelId"], { name: "poll_votes_channel_id" });
    await queryInterface.addIndex("PollVotes", ["pollId", "userId", "optionId"], {
      name: "poll_vote_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("PollVotes");
  },
};
