"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class VoiceEnforcement extends Model {}
  VoiceEnforcement.init(
    {
      action: { type: DataTypes.STRING(16), allowNull: false },
      roomName: { type: DataTypes.STRING(320), allowNull: false },
      identity: { type: DataTypes.STRING(320), allowNull: true },
      tokenGuids: { type: DataTypes.TEXT, allowNull: true },
      attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      nextAttemptAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    { sequelize, modelName: "VoiceEnforcement", indexes: [{ fields: ["nextAttemptAt"] }] },
  );
  return VoiceEnforcement;
};
