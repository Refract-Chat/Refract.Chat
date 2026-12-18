"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable("UserVaults", {
      userId: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      version: { type: Sequelize.INTEGER, allowNull: false },
      revision: { type: Sequelize.INTEGER, allowNull: false },
      slots: { type: Sequelize.JSON, allowNull: false },
      contents: { type: Sequelize.JSON, allowNull: false },
      signature: { type: Sequelize.JSON, allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserVaults");
  },
};
