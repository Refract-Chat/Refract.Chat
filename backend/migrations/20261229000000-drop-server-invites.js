"use strict";

/**
 * An invite to a friend is an invite link in an ordinary message, so the
 * separate invites go. A message that carried one keeps its text.
 *
 * The columns are dropped in SQL: on SQLite, removeColumn rebuilds the whole table.
 */
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.dropTable("ServerInvites");
    for (const column of ["inviteServerId", "inviteStatus", "inviteData"]) {
      await queryInterface.sequelize.query(`ALTER TABLE \`Messages\` DROP COLUMN \`${column}\``);
    }
  },

  async down(queryInterface, Sequelize) {
    await require("./20261216000018-create-server-invites").up(queryInterface, Sequelize);
    await queryInterface.addColumn("Messages", "inviteServerId", { type: Sequelize.INTEGER });
    await queryInterface.addColumn("Messages", "inviteStatus", { type: Sequelize.STRING(16) });
    await queryInterface.addColumn("Messages", "inviteData", { type: Sequelize.TEXT("medium") });
  },
};
