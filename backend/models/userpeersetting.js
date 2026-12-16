"use strict";
const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class UserPeerSetting extends Model {
    static associate(models) {
      UserPeerSetting.belongsTo(models.User, {
        foreignKey: "userId",
        as: "owner",
      });

      UserPeerSetting.belongsTo(models.User, {
        foreignKey: "peerId",
        as: "peer",
      });
    }
  }

  UserPeerSetting.init(
    {
      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      peerId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      // null means the peer sees the real status
      maskedStatus: {
        type: DataTypes.STRING(8),
        allowNull: true,
      },

      isMuted: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // Manual soundboard clips only; entrance sounds remain audible.
      soundboardMuted: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // null means the default playback volume
      volumePercent: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      // the volume while the peer is in a call from the mobile app; null means
      // the default, not volumePercent
      mobileVolumePercent: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      // a note about the peer that only the owner sees
      note: {
        type: DataTypes.STRING(256),
        allowNull: true,
      },

      // private labels about the peer, a JSON array of strings; null means none
      tags: {
        type: DataTypes.JSON,
        allowNull: true,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "UserPeerSetting",
    },
  );

  return UserPeerSetting;
};
