"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable("AnalyticsSettings", {
      id: { type: Sequelize.INTEGER, primaryKey: true, allowNull: false },
      enabled: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      activity: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      connections: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      regions: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      serverMetrics: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      profiles: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      retentionDays: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 30 },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("AnalyticsSettings");
  },
};
