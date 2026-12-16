"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("UserTokens")) return; // made by the migrations before the baseline
    await queryInterface.createTable("UserTokens", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      guid: { type: Sequelize.STRING(320), allowNull: false, unique: true },
      tokenHash: {
        type: Sequelize.STRING(128),
        allowNull: false,
        unique: true,
        comment: "Hashed token value for security",
      },
      tokenType: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "SESSION" },
      expiresAt: { type: Sequelize.DATE(3), allowNull: false },
      lastUsedAt: { type: Sequelize.DATE(3) },
      deviceInfo: {
        type: Sequelize.TEXT("medium"),
        comment: "JSON containing device/client information (user agent, IP, etc.)",
      },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      parentGuid: { type: Sequelize.STRING(320) },
      previousTokenHash: { type: Sequelize.STRING(128) },
      rotatedAt: { type: Sequelize.DATE(3) },
      lastIp: { type: Sequelize.STRING(64) },
    });
    await queryInterface.addIndex("UserTokens", ["expiresAt"], { name: "user_token_expires_idx" });
    await queryInterface.addIndex("UserTokens", ["tokenHash"], { name: "user_token_hash_idx" });
    await queryInterface.addIndex("UserTokens", ["parentGuid"], { name: "user_token_parent" });
    await queryInterface.addIndex("UserTokens", ["userId", "tokenType"], { name: "user_token_user_type_idx" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserTokens");
  },
};
