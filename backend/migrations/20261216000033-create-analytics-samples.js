"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("AnalyticsSamples")) return; // made by the migrations before the baseline
    await queryInterface.createTable("AnalyticsSamples", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      nodeId: { type: Sequelize.STRING(96), allowNull: false },
      bucketMs: { type: Sequelize.BIGINT, allowNull: false },
      capturedAt: { type: Sequelize.DATE(3), allowNull: false },
      intervalSeconds: { type: Sequelize.DOUBLE, allowNull: false },
      platform: { type: Sequelize.STRING(32) },
      arch: { type: Sequelize.STRING(32) },
      nodeVersion: { type: Sequelize.STRING(32) },
      cpuCount: { type: Sequelize.INTEGER },
      regions: { type: Sequelize.JSON },
      processCpuPercent: { type: Sequelize.DOUBLE },
      hostCpuPercent: { type: Sequelize.DOUBLE },
      processRssBytes: { type: Sequelize.DOUBLE },
      processHeapUsedBytes: { type: Sequelize.DOUBLE },
      processHeapTotalBytes: { type: Sequelize.DOUBLE },
      hostMemoryUsedBytes: { type: Sequelize.DOUBLE },
      hostMemoryTotalBytes: { type: Sequelize.DOUBLE },
      uptimeSeconds: { type: Sequelize.DOUBLE },
      eventLoopLagMs: { type: Sequelize.DOUBLE },
      httpRequests: { type: Sequelize.DOUBLE },
      httpErrors: { type: Sequelize.DOUBLE },
      httpLatencyMeanMs: { type: Sequelize.DOUBLE },
      httpLatencyP95Ms: { type: Sequelize.DOUBLE },
      socketConnections: { type: Sequelize.DOUBLE },
      connectedUsers: { type: Sequelize.DOUBLE },
      socketConnects: { type: Sequelize.DOUBLE },
      socketDisconnects: { type: Sequelize.DOUBLE },
      pingMeanMs: { type: Sequelize.DOUBLE },
      pingP95Ms: { type: Sequelize.DOUBLE },
      pingMaxMs: { type: Sequelize.DOUBLE },
      pingSamples: { type: Sequelize.DOUBLE },
      messagesCreated: { type: Sequelize.DOUBLE },
      usersCreated: { type: Sequelize.DOUBLE },
      uploadsCreated: { type: Sequelize.DOUBLE },
      reactionsCreated: { type: Sequelize.DOUBLE },
      eventLoopLagMaxMs: { type: Sequelize.DOUBLE },
      callsActive: { type: Sequelize.DOUBLE },
      callParticipants: { type: Sequelize.DOUBLE },
      callCameras: { type: Sequelize.DOUBLE },
      callScreens: { type: Sequelize.DOUBLE },
      redisMemoryBytes: { type: Sequelize.DOUBLE },
      redisClients: { type: Sequelize.DOUBLE },
      redisOpsPerSec: { type: Sequelize.DOUBLE },
      redisHitRatePercent: { type: Sequelize.DOUBLE },
      redisKeys: { type: Sequelize.DOUBLE },
    });
    await queryInterface.addIndex("AnalyticsSamples", ["nodeId", "bucketMs"], {
      name: "analytics_sample_node_minute",
      unique: true,
    });
    await queryInterface.addIndex("AnalyticsSamples", ["bucketMs"], { name: "analytics_sample_time" });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("AnalyticsSamples");
  },
};
