import { ChannelType, IMessagePoll, IPollInput, PollChartType } from "@refract-chat/sdk";
import { fn, col } from "sequelize";

import database from "../../models";
const { Poll, PollVote, ChannelMember, sequelize } = database;

type StoredOption = { id: number; text: string };
type Tally = { votes: Map<number, number>; voters: number };

/** the answers as stored; some dialects hand JSON columns back as text */
function readOptions(value: unknown): StoredOption[] {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.filter(
    (option): option is StoredOption => Number.isInteger(option?.id) && typeof option?.text === "string",
  );
}

export default class PollService {
  /** what a poll's message says wherever its card does not fit: notifications, replies, forwards */
  static fallbackContent(question: string): string {
    return `Poll: ${question}`;
  }

  /**
   * Polls go in server text channels and group chats. A one-to-one
   * conversation has no one to poll but the other person, and voice channels
   * have no message list to put one in.
   */
  static async channelAllowsPolls(channel: any): Promise<boolean> {
    if (channel.type === ChannelType.SERVER_TEXT) return true;
    if (channel.type !== ChannelType.PRIVATE) return false;

    const memberCount = Array.isArray(channel.members)
      ? channel.members.length
      : await ChannelMember.count({ where: { channelId: channel.id } });
    return memberCount > 2;
  }

  /** Store a poll for a message just created; answers are numbered from 1 in the order given. */
  static async create(
    payload: { messageId: number; channelId: number; createdBy: number; input: IPollInput },
    transaction?: any,
  ) {
    return Poll.create(
      {
        messageId: payload.messageId,
        channelId: payload.channelId,
        createdBy: payload.createdBy,
        question: payload.input.question,
        options: payload.input.options.map((text, index) => ({ id: index + 1, text })),
        allowMultiple: payload.input.allowMultiple,
        chartType: payload.input.chartType,
        endsAt: new Date(Date.now() + payload.input.durationSeconds * 1000),
      },
      { transaction },
    );
  }

  static async getByMessageId(messageId: number) {
    return Poll.findOne({ where: { messageId } });
  }

  static optionIds(poll: any): number[] {
    return readOptions(poll.options).map((option) => option.id);
  }

  static isOpen(poll: any, now: number = Date.now()): boolean {
    return new Date(poll.endsAt).getTime() > now;
  }

  /** votes per answer and distinct voters, for each of these polls, in two grouped queries */
  private static async tally(pollIds: number[]): Promise<Map<number, Tally>> {
    const tallies = new Map<number, Tally>();
    if (pollIds.length === 0) return tallies;
    for (const pollId of pollIds) tallies.set(pollId, { votes: new Map(), voters: 0 });

    const [perOption, perPoll] = await Promise.all([
      PollVote.findAll({
        where: { pollId: pollIds },
        attributes: ["pollId", "optionId", [fn("COUNT", col("id")), "count"]],
        group: ["pollId", "optionId"],
        raw: true,
      }),
      PollVote.findAll({
        where: { pollId: pollIds },
        attributes: ["pollId", [fn("COUNT", fn("DISTINCT", col("userId"))), "voters"]],
        group: ["pollId"],
        raw: true,
      }),
    ]);

    for (const row of perOption as any[]) {
      tallies.get(Number(row.pollId))?.votes.set(Number(row.optionId), Number(row.count));
    }
    for (const row of perPoll as any[]) {
      const tally = tallies.get(Number(row.pollId));
      if (tally) tally.voters = Number(row.voters);
    }
    return tallies;
  }

  /** the answers one person has picked, per poll */
  private static async choicesOf(pollIds: number[], userId: number | null): Promise<Map<number, Set<number>>> {
    const choices = new Map<number, Set<number>>();
    if (pollIds.length === 0 || !userId) return choices;

    const rows = await PollVote.findAll({
      where: { pollId: pollIds, userId },
      attributes: ["pollId", "optionId"],
      raw: true,
    });
    for (const row of rows as any[]) {
      const pollId = Number(row.pollId);
      if (!choices.has(pollId)) choices.set(pollId, new Set());
      choices.get(pollId)!.add(Number(row.optionId));
    }
    return choices;
  }

  private static toApi(poll: any, tally: Tally | undefined, mine: Set<number> | undefined): IMessagePoll {
    return {
      id: poll.id,
      messageId: poll.messageId,
      createdBy: poll.createdBy,
      question: poll.question,
      options: readOptions(poll.options).map((option) => ({
        id: option.id,
        text: option.text,
        votes: tally?.votes.get(option.id) ?? 0,
        me: mine?.has(option.id) ?? false,
      })),
      allowMultiple: !!poll.allowMultiple,
      chartType: poll.chartType as PollChartType,
      endsAt: new Date(poll.endsAt).toISOString(),
      totalVoters: tally?.voters ?? 0,
    };
  }

  /**
   * Fold each message's poll into a page of messages, as `viewerId` sees it.
   * A null viewer marks no answer as theirs, for payloads everyone receives.
   */
  static async attachToMessages(messages: any[], viewerId: number | null): Promise<any[]> {
    if (!Array.isArray(messages) || messages.length === 0) return messages;

    const polls = await Poll.findAll({ where: { messageId: messages.map((message) => message.id) } });
    if (polls.length === 0) return messages;

    const pollIds = polls.map((poll) => poll.id);
    const [tallies, choices] = await Promise.all([this.tally(pollIds), this.choicesOf(pollIds, viewerId)]);
    const byMessage = new Map<number, IMessagePoll>(
      polls.map((poll) => [poll.messageId, this.toApi(poll, tallies.get(poll.id), choices.get(poll.id))]),
    );

    return messages.map((message) =>
      byMessage.has(message.id) ? { ...message, poll: byMessage.get(message.id) } : message,
    );
  }

  static async attachToMessage(message: any, viewerId: number | null): Promise<any> {
    const [withPoll] = await this.attachToMessages([message], viewerId);
    return withPoll ?? message;
  }

  /** a poll as `viewerId` sees it */
  static async present(poll: any, viewerId: number | null): Promise<IMessagePoll> {
    const [tallies, choices] = await Promise.all([this.tally([poll.id]), this.choicesOf([poll.id], viewerId)]);
    return this.toApi(poll, tallies.get(poll.id), choices.get(poll.id));
  }

  /** the answers someone has picked in one poll, in answer order */
  static async choices(poll: any, userId: number): Promise<number[]> {
    const mine = (await this.choicesOf([poll.id], userId)).get(poll.id) ?? new Set<number>();
    return this.optionIds(poll).filter((id) => mine.has(id));
  }

  /** Replace someone's vote with these answers; none takes it back. Callers check the ids. */
  static async vote(poll: any, userId: number, optionIds: number[]): Promise<void> {
    await sequelize.transaction(async (transaction: any) => {
      await PollVote.destroy({ where: { pollId: poll.id, userId }, transaction });
      if (optionIds.length === 0) return;
      await PollVote.bulkCreate(
        optionIds.map((optionId) => ({ pollId: poll.id, channelId: poll.channelId, userId, optionId })),
        { transaction },
      );
    });
  }

  /** Close voting now. An already ended poll keeps the time it ended. */
  static async end(poll: any): Promise<void> {
    if (!this.isOpen(poll)) return;
    await poll.update({ endsAt: new Date() });
  }

  /** a message's poll goes with it; votes first, while they can still be found by poll */
  static async deleteForMessage(messageId: number, transaction?: any): Promise<void> {
    const poll = await Poll.findOne({ where: { messageId }, attributes: ["id"], transaction });
    if (!poll) return;
    await PollVote.destroy({ where: { pollId: poll.id }, transaction });
    await Poll.destroy({ where: { id: poll.id }, transaction });
  }

  /** every poll in these channels, for when the channels themselves go */
  static async deleteForChannels(channelIds: number[], transaction?: any): Promise<void> {
    if (channelIds.length === 0) return;
    await PollVote.destroy({ where: { channelId: channelIds }, transaction });
    await Poll.destroy({ where: { channelId: channelIds }, transaction });
  }
}
