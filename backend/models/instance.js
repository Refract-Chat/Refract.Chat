"use strict";
const { Model } = require("sequelize");

/**
 * Another Refract instance this one has talked to, as its well-known file
 * described it. Users, servers and channels it owns are mirrored here with its
 * id in `instanceId`; this instance itself never has a row.
 */
module.exports = (sequelize, DataTypes) => {
  class Instance extends Model {
    static associate(models) {
      // no foreign keys: forgetting an instance must not cascade into its users
      Instance.hasMany(models.User, { as: "users", foreignKey: "instanceId", constraints: false });
      Instance.hasMany(models.Server, { as: "servers", foreignKey: "instanceId", constraints: false });
      Instance.hasMany(models.Channel, { as: "channels", foreignKey: "instanceId", constraints: false });
    }
  }

  Instance.init(
    {
      baseUrl: {
        type: DataTypes.STRING(320),
        allowNull: false,
        unique: true,
        comment: "instance domain, lowercase, e.g. 'chat.example.com' or 'localhost:8778'",
      },
      livekitServerUrl: {
        type: DataTypes.STRING(320),
        allowNull: false,
        defaultValue: "",
        comment: "LiveKit WebSocket URL; empty when it has none",
      },
      // base64 SPKI DER Ed25519 key it signs requests with
      publicKey: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      // base of its server-to-server API
      federationUrl: {
        type: DataTypes.STRING(512),
        allowNull: true,
      },
      // when its well-known file was last read
      lastFetchedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },
      // the last request from or delivery to it that worked, and the last that didn't
      lastSeenAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },
      lastErrorAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },
      // approved, pending (an admin must approve it first) or rejected
      trust: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: "approved",
      },
      // when the key in publicKey was pinned
      keyPinnedAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },
      // a well-known file naming a new key, as JSON, waiting for an admin to accept it
      pendingWellKnown: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      pendingKeySeenAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },
      // a key an admin refused; seeing it again doesn't ask again
      rejectedPublicKey: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      // available, or unavailable after deliveries kept failing and a check found it down
      status: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: "available",
      },
      unavailableSince: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },
      nextProbeAt: {
        type: DataTypes.DATE(3),
        allowNull: true,
      },
      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "Instance",
    },
  );

  return Instance;
};
