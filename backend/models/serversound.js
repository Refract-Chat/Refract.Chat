"use strict";
const { Model } = require("sequelize");

/**
 * A clip on a server's soundboard. Members with `use_soundboard` play it into
 * a voice call from their own client; the file itself is media of type
 * soundboard_sound, linked while the sound exists.
 */
module.exports = (sequelize, DataTypes) => {
  class ServerSound extends Model {
    static associate(models) {
      ServerSound.belongsTo(models.Media, {
        foreignKey: "mediaId",
        as: "mediaObject",
        constraints: false,
      });

      // a creator's account going away must not take their sounds with it
      ServerSound.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "creator",
        constraints: false,
      });
    }
  }

  ServerSound.init(
    {
      guid: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
      },

      serverId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      categoryId: {
        type: DataTypes.INTEGER,
        allowNull: true,
        defaultValue: null,
      },

      name: {
        type: DataTypes.STRING(32),
        allowNull: false,
      },

      // a Unicode emoji or custom:<id> key shown on the sound's button
      emoji: {
        type: DataTypes.STRING(32),
        allowNull: true,
      },

      mediaId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      // measured by the uploader's browser; bounded by MAX_SOUNDBOARD_SOUND_DURATION_MS
      durationMs: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      // 0-100, how loud the sound is sent into the call
      volume: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 100,
      },

      createdBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerSound",
    },
  );

  return ServerSound;
};
