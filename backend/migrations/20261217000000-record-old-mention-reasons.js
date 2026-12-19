"use strict";

/**
 * Messages sent before a mention's reasons were recorded have an audience but no reasons, and counted as naming
 * everyone in it. Records them that way, so every message has its reasons.
 */
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const q = (name) => queryInterface.quoteIdentifier(name);
    // JSON null is stored as SQL NULL or as the text `null`, depending on how it was written
    const isNull = (column) => `(${q(column)} IS NULL OR LOWER(JSON_TYPE(${q(column)})) = 'null')`;
    await queryInterface.sequelize.query(
      `UPDATE ${q("Messages")} SET ${q("mentionDirectUserIds")} = ${q("mentionUserIds")}
       WHERE NOT ${isNull("mentionUserIds")} AND ${isNull("mentionDirectUserIds")}`,
    );
  },

  async down() {},
};
