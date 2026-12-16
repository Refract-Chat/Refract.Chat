"use strict";
const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class CalendarInvitation extends Model {
    static associate(models) {
      CalendarInvitation.belongsTo(models.CalendarEvent, { foreignKey: "eventId", as: "event", onDelete: "CASCADE" });
      CalendarInvitation.belongsTo(models.Server, { foreignKey: "serverId", as: "server", onDelete: "CASCADE" });
      CalendarInvitation.belongsTo(models.User, { foreignKey: "userId", as: "user", onDelete: "CASCADE" });
    }
  }
  CalendarInvitation.init(
    {
      eventId: { type: DataTypes.INTEGER, allowNull: false },
      serverId: { type: DataTypes.INTEGER, allowNull: false },
      userId: { type: DataTypes.INTEGER, allowNull: false },
      // Immutable provenance, retained when the inviting account is deleted.
      invitedBy: { type: DataTypes.INTEGER, allowNull: false },
      status: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: "pending",
        validate: { isIn: [["pending", "accepted", "tentative", "declined"]] },
      },
      readAt: { type: DataTypes.DATE(3), allowNull: true },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "CalendarInvitation",
      indexes: [
        { unique: true, fields: ["eventId", "userId"], name: "calendar_invitation_unique" },
        { fields: ["userId", "readAt"], name: "calendar_invitation_inbox" },
        { fields: ["serverId", "userId"], name: "calendar_invitation_member" },
      ],
    },
  );
  return CalendarInvitation;
};
