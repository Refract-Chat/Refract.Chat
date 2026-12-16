"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class Message extends Model {
    static associate(models) {
      Message.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "author",
      });

      Message.belongsTo(models.Channel, {
        foreignKey: "channelId",
        as: "channel",
      });

      Message.belongsTo(models.Message, {
        foreignKey: "replyToMessageId",
        as: "replyTo",
      });

      Message.belongsTo(models.Message, {
        foreignKey: "forwardedFromMessageId",
        as: "forwardedFrom",
      });

      Message.belongsToMany(models.Media, {
        through: models.MessageMedia,
        foreignKey: "messageId",
        otherKey: "mediaId",
        as: "media",
      });

      Message.hasMany(models.ChannelPin, {
        foreignKey: "messageId",
        as: "pins",
      });
    }
  }

  Message.init(
    {
      guid: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
      },

      createdBy: {
        type: DataTypes.INTEGER,
      },
      channelId: {
        type: DataTypes.INTEGER,
      },

      content: DataTypes.TEXT,
      // Server-generated membership notices have no user author.
      systemType: { type: DataTypes.STRING(32), allowNull: true },
      mentionUserIds: { type: DataTypes.JSON, allowNull: true },
      // the message this one replies to; null once that message is deleted
      replyToMessageId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },
      // where a forwarded message came from
      forwardedFromMessageId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },
      forwardedFromChannelId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      isEdited: {
        type: DataTypes.BOOLEAN,
        defaultValue: false,
        allowNull: false,
      },

      // sent with `/!`. the recipient is reminded about it until they read it
      isUrgent: {
        type: DataTypes.BOOLEAN,
        defaultValue: false,
        allowNull: false,
      },

      // how each member of mentionUserIds came to be in it: named, through a
      // role, or through @everyone/@channel. NULL on messages from before these
      // were kept, which count the whole audience as named.
      mentionDirectUserIds: { type: DataTypes.JSON, allowNull: true },
      mentionRoleUserIds: { type: DataTypes.JSON, allowNull: true },
      mentionEveryone: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // hidden messages stay in the log, shown collapsed until revealed.
      // `ban`: its author was banned and their messages hidden with it
      hiddenReason: {
        type: DataTypes.STRING(16),
        allowNull: true,
      },

      // on a copy of another instance's message: the version (its updatedAt
      // there) last applied, so an older one arriving late is ignored
      remoteVersion: {
        type: DataTypes.DATE(3),
        allowNull: true,
        defaultValue: null,
      },
      // Independent owner sequence: reaction removals must survive late history/text updates.
      hiddenAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },

      // a server invite this message carries, kept after the invite is answered
      inviteServerId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      // pending | accepted | declined | cancelled
      inviteStatus: {
        type: DataTypes.STRING(16),
        allowNull: true,
      },
      inviteData: { type: DataTypes.TEXT("medium"), allowNull: true },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "Message",
      indexes: [
        { fields: ["channelId", "createdAt", "id"], name: "messages_channel_created" },
        { fields: ["updatedAt", "id"], name: "messages_updated" },
      ],
    },
  );
  return Message;
};
