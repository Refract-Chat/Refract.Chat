"use strict";
const { Model } = require("sequelize");

/**
 * A poll carried by a message. The message holds a plain-text fallback for
 * notifications, replies and forwards; this holds what the card shows.
 *
 * The answers are fixed once posted, so they live in `options` as
 * `[{ id, text }]` rather than a table of their own. Votes point at those ids.
 */
module.exports = (sequelize, DataTypes) => {
  class Poll extends Model {
    static associate(models) {
      Poll.belongsTo(models.Message, {
        foreignKey: "messageId",
        as: "message",
        constraints: false,
      });

      Poll.hasMany(models.PollVote, {
        foreignKey: "pollId",
        as: "votes",
        constraints: false,
      });
    }
  }

  Poll.init(
    {
      messageId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        unique: true,
      },

      // kept so a channel's or server's polls can be cleared without a join
      channelId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      createdBy: {
        type: DataTypes.INTEGER,
        allowNull: true,
      },

      question: {
        type: DataTypes.STRING(300),
        allowNull: false,
      },

      options: {
        type: DataTypes.JSON,
        allowNull: false,
      },

      allowMultiple: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },

      // bar | pie: how the results are drawn unless a viewer switches
      chartType: {
        type: DataTypes.STRING(8),
        allowNull: false,
        defaultValue: "bar",
      },

      // voting closes here; ending a poll early moves it to that moment
      endsAt: {
        type: DataTypes.DATE(3),
        allowNull: false,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "Poll",
      indexes: [{ fields: ["channelId"] }],
    },
  );

  return Poll;
};
