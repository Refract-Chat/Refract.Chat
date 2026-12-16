"use strict";
const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class CalendarReminder extends Model {
    static associate(models) {
      CalendarReminder.belongsTo(models.CalendarEvent, { foreignKey: "eventId", as: "event", onDelete: "CASCADE" });
      CalendarReminder.belongsTo(models.User, { foreignKey: "userId", as: "user", onDelete: "CASCADE" });
    }
  }
  CalendarReminder.init(
    {
      eventId: { type: DataTypes.INTEGER, allowNull: false },
      userId: { type: DataTypes.INTEGER, allowNull: false },
      // Attendee rows also hold durable delivery state. Preferences are evaluated at delivery time.
      notifiedAt: { type: DataTypes.DATE(3), allowNull: true },
      snoozedUntil: { type: DataTypes.DATE(3), allowNull: true },
      dismissedAt: { type: DataTypes.DATE(3), allowNull: true },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "CalendarReminder",
      indexes: [
        { unique: true, fields: ["eventId", "userId"], name: "calendar_event_attendee_unique" },
        { fields: ["userId"] },
      ],
    },
  );
  return CalendarReminder;
};
