"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("CalendarReminders")) return; // made by the migrations before the baseline
    await queryInterface.createTable("CalendarReminders", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      eventId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "CalendarEvents", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      notifiedAt: { type: Sequelize.DATE(3) },
      snoozedUntil: { type: Sequelize.DATE(3) },
      dismissedAt: { type: Sequelize.DATE(3) },
    });
    await queryInterface.addIndex("CalendarReminders", ["eventId", "userId"], {
      name: "calendar_event_attendee_unique",
      unique: true,
    });
    await queryInterface.addIndex("CalendarReminders", ["userId"], { name: "calendar_reminders_user" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("CalendarReminders");
  },
};
