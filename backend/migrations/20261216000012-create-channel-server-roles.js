"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const tables = (await queryInterface.showAllTables()).map((table) =>
      typeof table === "string" ? table : table.tableName,
    );
    if (tables.includes("ChannelServerRoles")) return; // made by the migrations before the baseline
    await queryInterface.createTable("ChannelServerRoles", {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      serverId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        comment: "server reference for direct cascade delete",
        references: { model: "Servers", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      channelId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        comment: "Reference to the channel",
        references: { model: "Channels", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      roleId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        comment: "Reference to the server role",
        references: { model: "ServerRoles", key: "id" },
        onDelete: "CASCADE",
        onUpdate: "CASCADE",
      },
      allowPermissionMask: {
        type: Sequelize.STRING(16),
        allowNull: false,
        defaultValue: "0",
        comment: "bitmask for allowed channel permissions (hex string)",
      },
      denyPermissionMask: {
        type: Sequelize.STRING(16),
        allowNull: false,
        defaultValue: "0",
        comment: "bitmask for denied channel permissions (hex string)",
      },
      createdAt: { type: Sequelize.DATE(3), allowNull: false },
      updatedAt: { type: Sequelize.DATE(3), allowNull: false },
    });
    await queryInterface.addIndex("ChannelServerRoles", ["channelId"], { name: "channel_server_roles_channel_idx" });
    await queryInterface.addIndex("ChannelServerRoles", ["roleId"], { name: "channel_server_roles_role_idx" });
    await queryInterface.addIndex("ChannelServerRoles", ["serverId", "channelId"], {
      name: "channel_server_roles_server_channel_idx",
    });
    await queryInterface.addIndex("ChannelServerRoles", ["channelId", "roleId"], {
      name: "channel_server_role_unique",
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable("ChannelServerRoles");
  },
};
