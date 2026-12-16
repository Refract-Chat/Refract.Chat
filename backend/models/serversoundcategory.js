"use strict";
const { Model } = require("sequelize");

/** A named soundboard group, scoped to one server. Sounds survive its removal. */
module.exports = (sequelize, DataTypes) => {
  class ServerSoundCategory extends Model {}

  ServerSoundCategory.init(
    {
      guid: { type: DataTypes.STRING(320), allowNull: false, unique: true },
      serverId: { type: DataTypes.INTEGER, allowNull: false },
      name: { type: DataTypes.STRING(32), allowNull: false },
      // display order among the server's categories, from 0
      position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ServerSoundCategory",
      indexes: [{ fields: ["serverId", "name"], unique: true, name: "server_sound_category_name_unique" }],
    },
  );
  return ServerSoundCategory;
};
