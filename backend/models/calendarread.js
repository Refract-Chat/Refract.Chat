"use strict";
const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class CalendarRead extends Model {
    static associate(models) {
      CalendarRead.belongsTo(models.Server, { foreignKey: "serverId", as: "server", onDelete: "CASCADE" });
      CalendarRead.belongsTo(models.User, { foreignKey: "userId", as: "user", onDelete: "CASCADE" });
      CalendarRead.belongsTo(models.CalendarEvent, { foreignKey: "eventId", as: "event", onDelete: "CASCADE" });
    }
  }
  CalendarRead.init(
    {
      serverId: { type: DataTypes.INTEGER, allowNull: false },
      userId: { type: DataTypes.INTEGER, allowNull: false },
      eventId: { type: DataTypes.INTEGER, allowNull: false },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "CalendarRead",
      indexes: [
        { unique: true, fields: ["eventId", "userId"], name: "calendar_read_unique" },
        { fields: ["serverId", "userId"] },
      ],
    },
  );
  return CalendarRead;
};
