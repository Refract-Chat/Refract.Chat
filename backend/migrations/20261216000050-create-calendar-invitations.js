"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("CalendarInvitations")) return; // made by the migrations before the baseline
    await queryInterface.createTable("CalendarInvitations", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      eventId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "CalendarEvents", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      serverId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Servers", key: "id" },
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
      invitedBy: { type: Sequelize.INTEGER, allowNull: false },
      status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: "pending" },
      readAt: { type: Sequelize.DATE(3) },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("CalendarInvitations", ["userId", "readAt"], { name: "calendar_invitation_inbox" });
    await queryInterface.addIndex("CalendarInvitations", ["serverId", "userId"], {
      name: "calendar_invitation_member",
    });
    await queryInterface.addIndex("CalendarInvitations", ["eventId", "userId"], {
      name: "calendar_invitation_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("CalendarInvitations");
  },
};
