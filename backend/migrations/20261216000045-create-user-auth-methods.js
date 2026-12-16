"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("UserAuthMethods")) return; // made by the migrations before the baseline
    await queryInterface.createTable("UserAuthMethods", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      userId: { type: Sequelize.INTEGER },
      method: { type: Sequelize.STRING },
      methodIdent: { type: Sequelize.STRING },
      methodSecret: { type: Sequelize.TEXT },
      methodData: { type: Sequelize.TEXT },
      resetBlockedTill: { type: Sequelize.DATE(3) },
      emailVerified: { type: Sequelize.BOOLEAN, comment: "email verification status (only used by email auth method)" },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("UserAuthMethods", ["method", "methodIdent"], {
      name: "user_auth_method_identity",
      unique: true,
    });
    await queryInterface.addIndex("UserAuthMethods", ["userId", "method"], {
      name: "user_auth_method_per_kind",
      unique: true,
    });
    await queryInterface.addIndex("UserAuthMethods", ["userId", "method", "methodIdent"], {
      name: "user_method_ident",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("UserAuthMethods");
  },
};
