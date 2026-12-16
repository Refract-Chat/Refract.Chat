"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("UserPeerSettings")) return; // made by the migrations before the baseline
    await queryInterface.createTable("UserPeerSettings", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      userId: { type: Sequelize.INTEGER, allowNull: false },
      peerId: { type: Sequelize.INTEGER, allowNull: false },
      maskedStatus: { type: Sequelize.STRING(8) },
      isMuted: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      volumePercent: { type: Sequelize.INTEGER },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      note: { type: Sequelize.STRING(256) },
      tags: { type: Sequelize.JSON },
      mobileVolumePercent: { type: Sequelize.INTEGER },
      soundboardMuted: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
    });
    await queryInterface.addIndex("UserPeerSettings", ["peerId", "maskedStatus"], {
      name: "user_peer_setting_masks_by_viewer",
    });
    await queryInterface.addIndex("UserPeerSettings", ["userId", "peerId"], {
      name: "user_peer_setting_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserPeerSettings");
  },
};
