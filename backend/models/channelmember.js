"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class ChannelMember extends Model {
    static associate(models) {
      ChannelMember.belongsTo(models.Channel, {
        foreignKey: "channelId",
        as: "channel",
      });

      ChannelMember.belongsTo(models.User, {
        foreignKey: "userId",
        as: "user",
      });
    }
  }
  ChannelMember.init(
    {
      channelId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        // references: {
        //   model: "Channels",
        //   key: "id",
        // },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        // references: {
        //   model: "Users",
        //   key: "id",
        // },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
      },

      role: {
        type: DataTypes.STRING(8),
        allowNull: false,
        defaultValue: "MEMBER",
      },

      // direct messages: this member took it out of their list; the next
      // message in it clears this and brings it back
      hiddenAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        defaultValue: null,
      },

      // direct messages: this member deleted it for themselves, and is only
      // given what was said after this
      clearedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        defaultValue: null,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "ChannelMember",
    },
  );
  return ChannelMember;
};
