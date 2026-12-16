"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class IpBan extends Model {}
  IpBan.init(
    {
      // a single address or a CIDR range, in canonical form
      address: { type: DataTypes.STRING(64), allowNull: false, unique: true },
      reason: { type: DataTypes.STRING(512), allowNull: true },
      // the account the address was banned from, when it came from one
      userId: { type: DataTypes.INTEGER, allowNull: true },
      createdBy: { type: DataTypes.INTEGER, allowNull: false },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    { sequelize, modelName: "IpBan" },
  );
  return IpBan;
};
