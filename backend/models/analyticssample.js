"use strict";
const { Model } = require("sequelize");

// One process per minute, without account identifiers, IP addresses or content.
module.exports = (sequelize, DataTypes) => {
  class AnalyticsSample extends Model {}
  const numeric = [
    "processCpuPercent",
    "hostCpuPercent",
    "processRssBytes",
    "processHeapUsedBytes",
    "processHeapTotalBytes",
    "hostMemoryUsedBytes",
    "hostMemoryTotalBytes",
    "uptimeSeconds",
    "eventLoopLagMs",
    "eventLoopLagMaxMs",
    "callsActive",
    "callParticipants",
    "callCameras",
    "callScreens",
    "redisMemoryBytes",
    "redisClients",
    "redisOpsPerSec",
    "redisHitRatePercent",
    "redisKeys",
    "httpRequests",
    "httpErrors",
    "httpLatencyMeanMs",
    "httpLatencyP95Ms",
    "socketConnections",
    "connectedUsers",
    "socketConnects",
    "socketDisconnects",
    "pingMeanMs",
    "pingP95Ms",
    "pingMaxMs",
    "pingSamples",
    "messagesCreated",
    "usersCreated",
    "uploadsCreated",
    "reactionsCreated",
  ];
  AnalyticsSample.init(
    {
      nodeId: { type: DataTypes.STRING(96), allowNull: false },
      bucketMs: { type: DataTypes.BIGINT, allowNull: false },
      capturedAt: { type: DataTypes.DATE(3), allowNull: false },
      intervalSeconds: { type: DataTypes.DOUBLE, allowNull: false },
      platform: { type: DataTypes.STRING(32), allowNull: true },
      arch: { type: DataTypes.STRING(32), allowNull: true },
      nodeVersion: { type: DataTypes.STRING(32), allowNull: true },
      cpuCount: { type: DataTypes.INTEGER, allowNull: true },
      regions: { type: DataTypes.JSON, allowNull: true },
      ...Object.fromEntries(numeric.map((name) => [name, { type: DataTypes.DOUBLE, allowNull: true }])),
    },
    {
      sequelize,
      modelName: "AnalyticsSample",
      timestamps: false,
      indexes: [
        { fields: ["nodeId", "bucketMs"], unique: true, name: "analytics_sample_node_minute" },
        { fields: ["bucketMs"], name: "analytics_sample_time" },
      ],
    },
  );
  return AnalyticsSample;
};
