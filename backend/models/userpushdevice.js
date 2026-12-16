"use strict";
const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class UserPushDevice extends Model {
    static associate(models) {
      UserPushDevice.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      });
    }
  }

  UserPushDevice.init(
    {
      userId: { type: DataTypes.INTEGER, allowNull: false },
      // The REFRESH token guid of the sign-in that registered it. Ending that sign-in removes the device.
      loginGuid: { type: DataTypes.STRING(320), allowNull: false },
      deviceId: { type: DataTypes.STRING(64), allowNull: false },
      platform: { type: DataTypes.STRING(16), allowNull: false },
      applicationId: { type: DataTypes.STRING(255), allowNull: false },
      token: { type: DataTypes.TEXT, allowNull: false },
      // Index a fixed-length hash, since FCM tokens can exceed MariaDB's index limit.
      tokenHash: { type: DataTypes.STRING(64), allowNull: false },
      // The device's own secret: every push to it is encrypted with this, so only the device can read it.
      encryptionKey: { type: DataTypes.STRING(64), allowNull: false },
      name: { type: DataTypes.STRING(64), allowNull: true },
      // Off holds the device's pushes back, and stays off when the phone registers again.
      enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      apnsEnvironment: { type: DataTypes.STRING(16), allowNull: true },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "UserPushDevice",
      indexes: [
        { unique: true, fields: ["deviceId"], name: "user_push_device_installation" },
        { unique: true, fields: ["tokenHash"], name: "user_push_device_token" },
        { fields: ["userId"], name: "user_push_device_user" },
        { fields: ["loginGuid"], name: "user_push_device_login" },
      ],
    },
  );
  return UserPushDevice;
};
