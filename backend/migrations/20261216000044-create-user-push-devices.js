"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("UserPushDevices")) return; // made by the migrations before the baseline
    await queryInterface.createTable("UserPushDevices", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      loginGuid: { type: Sequelize.STRING(320), allowNull: false },
      deviceId: { type: Sequelize.STRING(64), allowNull: false },
      platform: { type: Sequelize.STRING(16), allowNull: false },
      applicationId: { type: Sequelize.STRING, allowNull: false },
      token: { type: Sequelize.TEXT, allowNull: false },
      tokenHash: { type: Sequelize.STRING(64), allowNull: false },
      encryptionKey: { type: Sequelize.STRING(64), allowNull: false },
      name: { type: Sequelize.STRING(64) },
      enabled: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      apnsEnvironment: { type: Sequelize.STRING(16) },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("UserPushDevices", ["deviceId"], {
      name: "user_push_device_installation",
      unique: true,
    });
    await queryInterface.addIndex("UserPushDevices", ["loginGuid"], { name: "user_push_device_login" });
    await queryInterface.addIndex("UserPushDevices", ["tokenHash"], { name: "user_push_device_token", unique: true });
    await queryInterface.addIndex("UserPushDevices", ["userId"], { name: "user_push_device_user" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserPushDevices");
  },
};
