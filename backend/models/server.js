"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class Server extends Model {
    /**
     * Helper method for defining associations.
     * This method is not a part of Sequelize lifecycle.
     * The `models/index` file will call this method automatically.
     */
    static associate(models) {
      Server.belongsTo(models.Instance, { as: "instance", foreignKey: "instanceId", constraints: false });

      // belongs to - single associations

      Server.belongsTo(models.User, {
        foreignKey: "createdBy",
        as: "creator",
      });

      Server.belongsTo(models.Media, {
        foreignKey: "icon",
        as: "iconMedia",
      });

      Server.belongsTo(models.Media, {
        foreignKey: "banner",
        as: "bannerMedia",
      });

      // has many - multiple associations

      Server.hasMany(models.ServerRole, {
        foreignKey: "serverId",
        as: "roles",
      });

      Server.hasMany(models.ServerMember, {
        foreignKey: "serverId",
        as: "members",
      });

      Server.hasMany(models.Channel, {
        foreignKey: "serverId",
        as: "channels",
      });

      Server.hasMany(models.ChannelCategory, {
        foreignKey: "serverId",
        as: "categories",
      });
    }
  }
  Server.init(
    {
      guid: {
        type: DataTypes.STRING(320), // guid capped at 320
        allowNull: false,
        unique: true,
      },

      createdBy: {
        type: DataTypes.INTEGER,
      },

      name: {
        type: DataTypes.STRING(128), // reasonable cap for instance names
        allowNull: false,
      },
      description: {
        type: DataTypes.TEXT,
        allowNull: true,
      },

      icon: {
        type: DataTypes.INTEGER,
        allowNull: true,
        // references: {
        //   model: "Media",
        //   key: "id",
        // },
        onDelete: "SET NULL",
      },
      banner: {
        type: DataTypes.INTEGER,
        allowNull: true,
        // references: {
        //   model: "Media",
        //   key: "id",
        // },
        onDelete: "SET NULL",
      },

      color: {
        type: DataTypes.STRING(7),
        allowNull: true,
      },

      config: {
        type: DataTypes.TEXT("medium"),
        allowNull: true,
      },

      defaultRoleId: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: {
          model: "ServerRoles",
          key: "id",
        },
        onDelete: "SET NULL",
        comment: "default role assigned to new members joining this server",
      },

      // where Uncategorized sits among the soundboard's categories; null: last
      soundboardUncategorizedPosition: {
        type: DataTypes.INTEGER,
        allowNull: true,
        defaultValue: null,
      },

      // set when another instance owns this and it is a copy: that instance's id,
      // when the copy was last brought up to date, and as of which of its versions
      instanceId: {
        type: DataTypes.INTEGER,
        allowNull: true,
        defaultValue: null,
      },
      remoteSyncedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
        defaultValue: null,
      },
      remoteVersion: {
        type: DataTypes.DATE(3),
        allowNull: true,
        defaultValue: null,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "Server",
    },
  );
  return Server;
};
