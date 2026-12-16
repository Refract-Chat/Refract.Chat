"use strict";

/**
 * The migrations after this one create the schema table by table, as the migrations before the first public
 * release left it. A database those migrations made already has every table, so each skips it. A database from
 * before them is refused here, rather than left half made.
 */
const LAST = "20261214000000-refresh-token-rotation.js";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (!tables.includes("Users")) return;
    const q = (name) => queryInterface.quoteIdentifier(name);
    const done = tables.includes("SequelizeMeta")
      ? await queryInterface.sequelize.query(`SELECT 1 FROM ${q("SequelizeMeta")} WHERE ${q("name")} = ?`, {
          replacements: [LAST],
          type: Sequelize.QueryTypes.SELECT,
        })
      : [];
    if (!done.length)
      throw new Error(
        `This database is older than the migration baseline: migrate it with a release that includes ${LAST} first.`,
      );
  },

  async down() {},
};
