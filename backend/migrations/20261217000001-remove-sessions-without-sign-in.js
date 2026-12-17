"use strict";

/** Sessions from before sign-in records belong to no sign-in; each expired a week after it was issued. */
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.bulkDelete("UserTokens", { tokenType: "SESSION", parentGuid: null });
  },

  async down() {},
};
