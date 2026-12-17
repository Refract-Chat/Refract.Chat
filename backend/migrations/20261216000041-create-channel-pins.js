"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable("ChannelPins", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      channelId: { type: Sequelize.INTEGER, allowNull: false },
      messageId: { type: Sequelize.INTEGER, allowNull: false },
      createdBy: { type: Sequelize.INTEGER },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("ChannelPins", ["channelId", "messageId"], {
      name: "channel_message_pin_unique",
      unique: true,
    });
    await queryInterface.addIndex("ChannelPins", ["channelId", "createdAt"], { name: "channel_pins_by_date" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ChannelPins");
  },
};
