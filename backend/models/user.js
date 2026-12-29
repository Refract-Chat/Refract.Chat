"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class User extends Model {
    static associate(models) {
      User.belongsTo(models.Instance, { as: "instance", foreignKey: "instanceId", constraints: false });

      // belongs to - single associations

      User.belongsTo(models.Media, {
        as: "iconMedia",
        foreignKey: "icon",
      });

      User.belongsTo(models.Media, {
        as: "bannerMedia",
        foreignKey: "banner",
      });

      // the tall picture behind the full-height profile panel
      User.belongsTo(models.Media, {
        as: "backgroundMedia",
        foreignKey: "background",
        constraints: false,
      });

      // pronouns, bio, colours and custom CSS; absent until any is set
      User.hasOne(models.UserProfile, {
        as: "profile",
        foreignKey: "userId",
        constraints: false,
      });

      User.hasMany(models.UserBadge, {
        as: "badges",
        foreignKey: "userId",
        constraints: false,
      });

      // has many - multiple associations

      User.hasMany(models.UserAuthMethod, {
        as: "authMethods",
        foreignKey: "userId",
      });

      User.hasMany(models.UserToken, {
        as: "tokens",
        foreignKey: "userId",
      });

      User.hasMany(models.UserPushDevice, {
        as: "pushDevices",
        foreignKey: "userId",
        onDelete: "CASCADE",
      });

      User.hasMany(models.Server, {
        as: "createdServers",
        foreignKey: "createdBy",
      });

      User.hasMany(models.Channel, {
        as: "createdChannels",
        foreignKey: "createdBy",
      });

      User.hasMany(models.Message, {
        as: "messages",
        foreignKey: "createdBy",
      });

      User.hasMany(models.ServerMember, {
        as: "serverMemberships",
        foreignKey: "userId",
      });

      User.hasMany(models.ChannelMember, {
        as: "channelMemberships",
        foreignKey: "userId",
      });

      User.hasMany(models.Friendship, {
        as: "initiatedFriendships",
        foreignKey: "initiatorId",
      });

      User.hasMany(models.Friendship, {
        as: "receivedFriendships",
        foreignKey: "recipientId",
      });

      // additional scopes

      User.addScope("withAuthMethods", {
        include: [{ model: models.UserAuthMethod, as: "authMethods", scope: "simpleScope" }],
        attributes: {},
      });
    }
  }
  User.init(
    {
      guid: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
      },

      // unique on this instance, ignoring case. People on other instances are kept
      // under their full address (alice@other.example), which a local name can't be
      username: {
        type: DataTypes.STRING,
        allowNull: false,
      },

      // shown instead of the username where set; the username stays the unique handle
      displayName: {
        type: DataTypes.STRING(32),
        allowNull: true,
      },

      // circle, square, squircle or hexagon; null is a circle
      avatarShape: {
        type: DataTypes.STRING(16),
        allowNull: true,
      },

      // A cosmetic easter egg, displayed wherever the user's avatar appears.
      turbo: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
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

      background: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      preferences: {
        type: DataTypes.TEXT("medium"),
        allowNull: true,
      },

      searchVisibility: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: "mutual_servers",
      },

      // who can message them; see USER_MESSAGE_POLICIES
      messagePolicy: {
        type: DataTypes.STRING(32),
        allowNull: false,
        defaultValue: "friends",
      },

      // top-level instance role for global permissions
      instanceRole: {
        type: DataTypes.STRING(8),
        allowNull: false,
        defaultValue: "USER",
      },

      // Bot identities never acquire human sessions or instance authority.
      isBot: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // user active status - one of: online, idle, dnd, offline
      activeStatus: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: "offline",
      },

      // Projection of the most recently active foreground socket; never a preference.
      mobilePlatform: {
        type: DataTypes.STRING(16),
        allowNull: true,
        defaultValue: null,
      },

      // the status they picked (idle, dnd, offline for invisible), or null for
      // online; connecting again restores it. Never sent to anyone else
      chosenStatus: {
        type: DataTypes.STRING(16),
        allowNull: true,
        defaultValue: null,
      },

      // user-defined status message (up to 128 chars)
      statusMessage: {
        type: DataTypes.STRING(128),
        allowNull: true,
      },

      // user-defined status emoji: a standard one, or a custom one's token (its name and media GUID)
      statusEmoji: {
        type: DataTypes.STRING(400),
        allowNull: true,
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
      modelName: "User",
      indexes: [{ name: "users_username_unique", unique: true, fields: ["username"] }],
      // defaultScope: {
      //   attributes: { exclude: ["hash"] },
      // },
      // scopes: {
      //   // include hash with this scope
      //   withHash: { attributes: {} },
      // },
    },
  );
  return User;
};
