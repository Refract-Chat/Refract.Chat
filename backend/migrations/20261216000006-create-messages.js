"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("Messages")) return; // made by the migrations before the baseline
    await queryInterface.createTable("Messages", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      guid: { type: Sequelize.STRING(320), allowNull: false },
      createdBy: { type: Sequelize.INTEGER },
      channelId: { type: Sequelize.INTEGER },
      content: { type: Sequelize.TEXT },
      isEdited: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      replyToMessageId: { type: Sequelize.INTEGER },
      forwardedFromMessageId: { type: Sequelize.INTEGER },
      forwardedFromChannelId: { type: Sequelize.INTEGER },
      mentionUserIds: { type: Sequelize.JSON },
      isUrgent: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      inviteServerId: { type: Sequelize.INTEGER },
      inviteStatus: { type: Sequelize.STRING(16) },
      mentionDirectUserIds: { type: Sequelize.JSON },
      mentionRoleUserIds: { type: Sequelize.JSON },
      mentionEveryone: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      hiddenReason: { type: Sequelize.STRING(16) },
      hiddenAt: { type: Sequelize.DATE(3) },
      remoteVersion: { type: Sequelize.DATE(3) },
      systemType: { type: Sequelize.STRING(32) },
      inviteData: { type: Sequelize.TEXT("medium") },
    });
    await queryInterface.addIndex("Messages", ["channelId", "createdAt", "id"], { name: "messages_channel_created" });
    await queryInterface.addIndex("Messages", ["channelId", "isUrgent", "createdAt"], {
      name: "messages_channel_urgent_created",
    });
    await queryInterface.addIndex("Messages", ["guid"], { name: "messages_guid_unique", unique: true });
    await queryInterface.addIndex("Messages", ["replyToMessageId"], { name: "messages_reply_to" });
    await queryInterface.addIndex("Messages", ["updatedAt", "id"], { name: "messages_updated" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("Messages");
  },
};
