"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("UserBadges")) return; // made by the migrations before the baseline
    await queryInterface.createTable("UserBadges", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      badgeId: { type: Sequelize.INTEGER, allowNull: false },
      userId: { type: Sequelize.INTEGER, allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      assignedBy: { type: Sequelize.INTEGER },
      reason: { type: Sequelize.STRING(190) },
      hidden: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      auto: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      seenAt: { type: Sequelize.DATE(3) },
    });
    await queryInterface.addIndex("UserBadges", ["serverId"], { name: "user_badge_server" });
    await queryInterface.addIndex("UserBadges", ["badgeId", "userId"], { name: "user_badge_unique", unique: true });
    await queryInterface.addIndex("UserBadges", ["userId"], { name: "user_badge_user" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserBadges");
  },
};
