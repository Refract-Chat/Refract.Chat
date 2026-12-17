"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable("IpBans", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      address: { type: Sequelize.STRING(64), allowNull: false, unique: true },
      reason: { type: Sequelize.STRING(512) },
      userId: { type: Sequelize.INTEGER },
      createdBy: { type: Sequelize.INTEGER, allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("IpBans");
  },
};
