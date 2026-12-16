"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class UserIpAddress extends Model {}
  UserIpAddress.init(
    {
      userId: { type: DataTypes.INTEGER, allowNull: false },
      address: { type: DataTypes.STRING(64), allowNull: false },
      firstSeenAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW },
      lastSeenAt: { type: DataTypes.DATE(3), allowNull: false, defaultValue: DataTypes.NOW },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "UserIpAddress",
      indexes: [
        { unique: true, fields: ["userId", "address"], name: "user_ip_addresses_user_address" },
        { fields: ["address"], name: "user_ip_addresses_address" },
      ],
    },
  );
  return UserIpAddress;
};
