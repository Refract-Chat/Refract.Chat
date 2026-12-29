"use strict";

/** A custom emoji in a status is stored as its token, which names its image by GUID. */
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // SQLite doesn't enforce the length, and changing a column there rebuilds the table
    if (queryInterface.sequelize.getDialect() === "sqlite") return;
    await queryInterface.changeColumn("Users", "statusEmoji", { type: Sequelize.STRING(400), allowNull: true });
  },

  async down() {},
};
