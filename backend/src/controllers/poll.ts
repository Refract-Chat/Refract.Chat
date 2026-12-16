import {
  ChannelMessagePollUpdatedEvent,
  hasChannelPermission,
  IMessagePollResponse,
  ISendMessageResponse,
  normalizePollInput,
  SocketEventType,
} from "@refract-chat/sdk";

import ChannelService from "../services/channel";
import MessageService from "../services/message";
import MessageReferenceService from "../services/messageReference";
import PollService from "../services/poll";
import SocketService from "../services/socket";
import PushService from "../services/push";

import { sendError, sendSuccess } from "../lib/responseHelper";
import AutoBadgeService from "../services/autoBadge";

export default class PollController {
  /**
   * The poll on a message in this channel, or a reply saying why there is none.
   * The message must be in the channel the permission check ran against.
   */
  private static async loadPoll(request, response): Promise<any | null> {
    const channelId = parseInt(request.params.channelId);
    const messageId = parseInt(request.params.messageId);

    if (Number.isNaN(channelId)) {
      sendError(response, "invalid_channel_id");
      return null;
    }
    if (Number.isNaN(messageId)) {
      sendError(response, "invalid_parameters", "invalid message id");
      return null;
    }

    const message = await MessageService.getVisibleInChannel(messageId, channelId, request.user!.id);
    if (!message) {
      sendError(response, "message_not_found", undefined, 404);
      return null;
    }

    const poll = await PollService.getByMessageId(messageId);
    if (!poll) {
      sendError(response, "poll_not_found", undefined, 404);
      return null;
    }
    return poll;
  }

  /**
   * Tell the channel the tallies moved. Everyone gets counts only; a voter's
   * own devices are also told what they picked, so their other windows agree.
   */
  private static async announce(poll: any, voterId: number | null): Promise<void> {
    const view = await PollService.present(poll, null);
    const payload: ChannelMessagePollUpdatedEvent = {
      channelId: poll.channelId,
      messageId: poll.messageId,
      options: view.options.map((option) => ({ id: option.id, votes: option.votes })),
      totalVoters: view.totalVoters,
      endsAt: view.endsAt,
    };

    if (voterId === null) {
      await SocketService.emitToChannel(poll.channelId, SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED, payload);
      return;
    }

    await SocketService.emitToChannelExcept(
      poll.channelId,
      voterId,
      SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED,
      payload,
    );
    await SocketService.emitToUser(voterId, SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED, {
      ...payload,
      myOptionIds: await PollService.choices(poll, voterId),
    });
  }

  // post a poll as a new message
  static createPoll = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const userPerms = (request as any).userChannelPermissions as bigint;
      const channelId = parseInt(request.params.channelId);

      if (Number.isNaN(channelId)) {
        return sendError(response, "invalid_channel_id");
      }

      const channel = await ChannelService.getById(channelId);
      if (!channel) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      if (!(await PollService.channelAllowsPolls(channel))) {
        return sendError(response, "polls_not_allowed");
      }

      const refusal = await ChannelService.messagingRefusal(channelId, userId);
      if (refusal) return sendError(response, refusal, undefined, 403);

      // a poll is a message, so it waits out slow mode like one
      const wait = await ChannelService.slowModeWait(channel, userId, userPerms);
      if (wait > 0) {
        return sendError(response, "slow_mode", `slow mode is on: wait ${wait}s before sending again`, 429);
      }

      const normalized = normalizePollInput(request.body);
      if (!normalized.ok) {
        return sendError(response, "invalid_parameters", normalized.message);
      }

      const created = await MessageService.create({
        channelId,
        createdBy: userId,
        content: PollService.fallbackContent(normalized.poll.question),
        poll: normalized.poll,
      });

      // nobody has voted yet, so this one view is right for everyone
      const message = await PollService.attachToMessage(
        await MessageReferenceService.attachToMessage(await MessageService.getByIdWithAuthor(created.id)),
        null,
      );

      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MESSAGE_ADDED, { message });
      PushService.queueMessage(created.id);
      AutoBadgeService.recordAction(userId, "poll_create");

      return sendSuccess<ISendMessageResponse>(response, { message });
    } catch (error) {
      next(error);
    }
  };

  // vote in a poll, change a vote, or take one back with an empty list
  static vote = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);

      // a vote reaches the other person, like a reaction does
      const refusal = Number.isNaN(channelId) ? null : await ChannelService.messagingRefusal(channelId, userId);
      if (refusal) return sendError(response, refusal, undefined, 403);

      const poll = await PollController.loadPoll(request, response);
      if (!poll) return;

      if (!PollService.isOpen(poll)) {
        return sendError(response, "poll_closed", undefined, 409);
      }

      const { optionIds } = request.body ?? {};
      if (!Array.isArray(optionIds) || optionIds.some((id) => !Number.isInteger(id))) {
        return sendError(response, "invalid_parameters", "optionIds must be a list of answer ids");
      }

      const chosen = [...new Set<number>(optionIds)];
      const known = new Set(PollService.optionIds(poll));
      if (chosen.some((id) => !known.has(id))) {
        return sendError(response, "invalid_parameters", "that answer is not in this poll");
      }
      if (!poll.allowMultiple && chosen.length > 1) {
        return sendError(response, "invalid_parameters", "this poll takes one answer");
      }

      await PollService.vote(poll, userId, chosen);
      await PollController.announce(poll, userId);
      // taking a vote back is not voting
      if (chosen.length > 0) AutoBadgeService.recordAction(userId, "poll_vote");

      return sendSuccess<IMessagePollResponse>(response, { poll: await PollService.present(poll, userId) });
    } catch (error) {
      next(error);
    }
  };

  // close voting now: the poll's creator, or anyone who can delete others' messages
  static end = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const userPerms = (request as any).userChannelPermissions as bigint;

      const poll = await PollController.loadPoll(request, response);
      if (!poll) return;

      if (poll.createdBy !== userId && !hasChannelPermission(userPerms, "manage_messages")) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }

      if (PollService.isOpen(poll)) {
        await PollService.end(poll);
        await PollController.announce(poll, null);
      }

      return sendSuccess<IMessagePollResponse>(response, { poll: await PollService.present(poll, userId) });
    } catch (error) {
      next(error);
    }
  };
}
