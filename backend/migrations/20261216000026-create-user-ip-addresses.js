"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable("UserIpAddresses", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      userId: { type: Sequelize.INTEGER, allowNull: false },
      address: { type: Sequelize.STRING(64), allowNull: false },
      firstSeenAt: { type: Sequelize.DATE(3), allowNull: false },
      lastSeenAt: { type: Sequelize.DATE(3), allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("UserIpAddresses", ["address"], { name: "user_ip_addresses_address" });
    await queryInterface.addIndex("UserIpAddresses", ["userId", "address"], {
      name: "user_ip_addresses_user_address",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserIpAddresses");
  },
};
