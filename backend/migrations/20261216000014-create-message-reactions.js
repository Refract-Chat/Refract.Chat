"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("MessageReactions")) return; // made by the migrations before the baseline
    await queryInterface.createTable("MessageReactions", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      messageId: { type: Sequelize.INTEGER, allowNull: false },
      channelId: { type: Sequelize.INTEGER, allowNull: false },
      createdBy: { type: Sequelize.INTEGER, allowNull: false },
      emojiKey: { type: Sequelize.STRING(64), allowNull: false },
      emoji: { type: Sequelize.STRING(64) },
      customEmojiId: { type: Sequelize.INTEGER },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    // MariaDB's general collations treat some unrelated emoji as equal: compare reaction keys exactly
    const dialect = queryInterface.sequelize.getDialect();
    if (dialect === "mariadb" || dialect === "mysql")
      await queryInterface.sequelize.query(
        "ALTER TABLE `MessageReactions` MODIFY `emojiKey` VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL",
      );
    await queryInterface.addIndex("MessageReactions", ["messageId", "emojiKey"], {
      name: "message_reactions_by_emoji",
    });
    await queryInterface.addIndex("MessageReactions", ["messageId", "createdBy", "emojiKey"], {
      name: "message_reaction_user_emoji_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("MessageReactions");
  },
};
