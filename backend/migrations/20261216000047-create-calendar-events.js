"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable("CalendarEvents", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      serverId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Servers", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      createdBy: { type: Sequelize.INTEGER, allowNull: false },
      name: { type: Sequelize.STRING(128), allowNull: false },
      banner: {
        type: Sequelize.INTEGER,
        references: { model: "Medias", key: "id" },
        onDelete: "SET NULL",
        onUpdate: "CASCADE",
      },
      startsAt: { type: Sequelize.DATE(3), allowNull: false },
      endsAt: { type: Sequelize.DATE(3), allowNull: false },
      allDay: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      channelReminderSentAt: { type: Sequelize.DATE(3) },
      description: { type: Sequelize.TEXT },
      location: { type: Sequelize.TEXT },
      channelId: { type: Sequelize.INTEGER },
    });
    await queryInterface.addIndex("CalendarEvents", ["serverId", "startsAt"], { name: "calendar_events_server_start" });
    await queryInterface.addIndex("CalendarEvents", ["startsAt"], { name: "calendar_events_start" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("CalendarEvents");
  },
};
