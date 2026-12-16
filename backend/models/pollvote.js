"use strict";
const { Model } = require("sequelize");

/**
 * One person's choice of one answer in a poll: a poll that allows several
 * answers has a row per answer picked. Only ever read back as tallies.
 */
module.exports = (sequelize, DataTypes) => {
  class PollVote extends Model {
    static associate(models) {
      PollVote.belongsTo(models.Poll, {
        foreignKey: "pollId",
        as: "poll",
        constraints: false,
      });
    }
  }

  PollVote.init(
    {
      pollId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      channelId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      userId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      // an id from the poll's `options`
      optionId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      createdAt: { type: DataTypes.DATE(3), allowNull: false },
      updatedAt: { type: DataTypes.DATE(3), allowNull: false },
    },
    {
      sequelize,
      modelName: "PollVote",
      indexes: [
        { unique: true, fields: ["pollId", "userId", "optionId"], name: "poll_vote_unique" },
        { fields: ["channelId"] },
      ],
    },
  );

  return PollVote;
};
