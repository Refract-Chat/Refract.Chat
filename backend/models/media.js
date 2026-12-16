"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class Media extends Model {
    static associate(models) {
      Media.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "creator",
        onDelete: "SET NULL",
      });

      Media.belongsToMany(models.Message, {
        through: models.MessageMedia,
        foreignKey: "mediaId",
        otherKey: "messageId",
        as: "messages",
      });
    }
  }
  Media.init(
    {
      guid: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
      },

      // where the bytes are stored: the GUID, unless they were stored under
      // another name (older uploads, copies of other instances' media)
      storageKey: {
        type: DataTypes.STRING(256),
        allowNull: false,
      },

      createdBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      // Immutable upload context. Deliberately not a cascading foreign key:
      // deleting a channel must never make its pending bot uploads unbound.
      botChannelId: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      status: {
        type: DataTypes.STRING(16),
        defaultValue: "pending",
        allowNull: false,
      },

      mediaType: DataTypes.STRING(32),
      mediaSize: DataTypes.INTEGER,

      fileName: DataTypes.STRING(128), // File name
      extension: DataTypes.STRING(16), // File extension (png, jpg, etc)

      storageUrl: DataTypes.TEXT,

      // a copy of media another instance holds; null for our own. No foreign key:
      // forgetting an instance must never cascade into what came from it
      instanceId: {
        type: DataTypes.INTEGER,
        allowNull: true,
        defaultValue: null,
      },
      // for a copy: when its bytes were fetched and kept here (null: not here now),
      // and when they were last served, so the least used are pruned first
      cachedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        defaultValue: null,
      },
      lastAccessedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        defaultValue: null,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "Media",
      tableName: "Medias",
      hooks: {
        beforeValidate(media) {
          if (!media.storageKey) media.storageKey = media.guid;
        },
      },
    },
  );
  return Media;
};
