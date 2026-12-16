"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("Friendships")) return; // made by the migrations before the baseline
    await queryInterface.createTable("Friendships", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      initiatorId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      recipientId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      status: {
        type: Sequelize.STRING(8),
        allowNull: false,
        defaultValue: "PENDING",
        comment:
          "friendship status: PENDING (awaiting response), ACCEPTED (friends), REJECTED (declined), BLOCKED (blocked by recipient)",
      },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
      guid: { type: Sequelize.STRING(320) },
    });
    await queryInterface.addIndex("Friendships", ["guid"], { name: "friendships_guid_unique", unique: true });
    await queryInterface.addIndex("Friendships", ["initiatorId"], { name: "idx_friendships_initiator" });
    await queryInterface.addIndex("Friendships", ["recipientId"], { name: "idx_friendships_recipient" });
    await queryInterface.addIndex("Friendships", ["initiatorId", "recipientId"], {
      name: "unique_friendship_pair",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("Friendships");
  },
};
