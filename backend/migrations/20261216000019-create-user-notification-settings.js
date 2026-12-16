"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("UserNotificationSettings")) return; // made by the migrations before the baseline
    await queryInterface.createTable("UserNotificationSettings", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      userId: { type: Sequelize.INTEGER, allowNull: false },
      serverId: { type: Sequelize.INTEGER, allowNull: false },
      channelId: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      muted: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      mutedUntil: { type: Sequelize.DATE(3) },
      level: { type: Sequelize.STRING(16) },
      suppressEveryone: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      suppressRoles: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("UserNotificationSettings", ["serverId", "channelId"], {
      name: "user_notification_setting_target",
    });
    await queryInterface.addIndex("UserNotificationSettings", ["userId", "serverId", "channelId"], {
      name: "user_notification_setting_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserNotificationSettings");
  },
};
