"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable("UserPublicKeys", {
      userId: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        allowNull: false,
        references: { model: "Users", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      version: { type: Sequelize.INTEGER, allowNull: false },
      userGuid: { type: Sequelize.STRING(256), allowNull: false },
      encryptionKey: { type: Sequelize.TEXT, allowNull: false },
      signingKey: { type: Sequelize.STRING(43), allowNull: false },
      pqSigningKey: { type: Sequelize.TEXT, allowNull: false },
      signature: { type: Sequelize.JSON, allowNull: false },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserPublicKeys");
  },
};
