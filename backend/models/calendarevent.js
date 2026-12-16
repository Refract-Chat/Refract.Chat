"use strict";
const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class CalendarEvent extends Model {
    static associate(models) {
      CalendarEvent.belongsTo(models.Server, { foreignKey: "serverId", as: "server", onDelete: "CASCADE" });
      CalendarEvent.belongsTo(models.Media, { foreignKey: "banner", as: "bannerMedia", onDelete: "SET NULL" });
      CalendarEvent.hasMany(models.CalendarReminder, { foreignKey: "eventId", as: "attendees", onDelete: "CASCADE" });
    }
  }
  CalendarEvent.init(
    {
      // The server itself is the calendar: there is no second calendar identity to create.
      serverId: { type: DataTypes.INTEGER, allowNull: false },
      createdBy: { type: DataTypes.INTEGER, allowNull: false },
      name: { type: DataTypes.STRING(128), allowNull: false },
      banner: { type: DataTypes.INTEGER, allowNull: true },
      startsAt: { type: DataTypes.DATE(3), allowNull: false },
      endsAt: { type: DataTypes.DATE(3), allowNull: false },
      allDay: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      channelReminderSentAt: { type: DataTypes.DATE(3), allowNull: true },
      description: { type: DataTypes.TEXT, allowNull: true },
      location: { type: DataTypes.TEXT, allowNull: true },
      channelId: { type: DataTypes.INTEGER, allowNull: true },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "CalendarEvent",
      indexes: [{ fields: ["serverId", "startsAt"] }, { fields: ["startsAt"] }],
    },
  );
  return CalendarEvent;
};
