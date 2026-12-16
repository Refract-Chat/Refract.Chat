"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("Users")) return; // made by the migrations before the baseline
    await queryInterface.createTable("Users", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      guid: { type: Sequelize.STRING(320), allowNull: false, unique: true },
      username: { type: Sequelize.STRING, allowNull: false },
      icon: { type: Sequelize.INTEGER },
      banner: { type: Sequelize.INTEGER },
      preferences: { type: Sequelize.TEXT("medium") },
      instanceRole: { type: Sequelize.STRING(8), allowNull: false, defaultValue: "USER" },
      activeStatus: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "offline" },
      statusMessage: { type: Sequelize.STRING(128) },
      statusEmoji: { type: Sequelize.STRING(10) },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      displayName: { type: Sequelize.STRING(32) },
      avatarShape: { type: Sequelize.STRING(16) },
      background: { type: Sequelize.INTEGER },
      chosenStatus: { type: Sequelize.STRING(16) },
      instanceId: { type: Sequelize.INTEGER },
      remoteSyncedAt: { type: Sequelize.DATE(3) },
      remoteVersion: { type: Sequelize.DATE(3) },
      isBot: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      turbo: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      mobilePlatform: { type: Sequelize.STRING(16) },
      searchVisibility: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "mutual_servers" },
      messagePolicy: { type: Sequelize.STRING(32), allowNull: false, defaultValue: "friends" },
    });
    await queryInterface.addIndex("Users", ["instanceId"], { name: "users_instance_id" });
    // usernames are unique ignoring case: MariaDB's collation already ignores it, SQLite's doesn't
    if (queryInterface.sequelize.getDialect() === "sqlite")
      await queryInterface.sequelize.query(
        "CREATE UNIQUE INDEX users_username_unique ON Users (username COLLATE NOCASE)",
      );
    else await queryInterface.addIndex("Users", ["username"], { name: "users_username_unique", unique: true });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("Users");
  },
};
