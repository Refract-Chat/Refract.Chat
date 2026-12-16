import { RESTClient } from "../client.js";
import {
  IGetChannelPinsResponse,
  ICreatePinResponse,
  IDeletePinResponse,
  ISendMessageResponse,
  ISendOrQueueMessageResponse,
  IDiscardQueuedMessageResponse,
  IEditMessageResponse,
  IDeleteMessageResponse,
  IChannelMessagesResponse,
  IMessageLocationResponse,
  IMessageReactionsResponse,
  IMessageReactionInput,
  IMessagePollResponse,
  IBuzzResponse,
  IPendingUrgentResponse,
  IPollInput,
  ISearchMessagesResponse,
} from "../types/index.js";
import { ISearchMessagesOptions, searchMessagesParams } from "./search.js";

export interface ISendMessageParams {
  channelId: number;
  content: string;
  mediaIds?: number[];
  /** must be a message in the same channel */
  replyToMessageId?: number | null;
  /** sent with `/!`; reminds the recipients until they read it */
  urgent?: boolean;
  /**
   * Picked by the client for each message, and sent again unchanged when
   * retrying it: in a channel another instance owns, a retry after a lost
   * answer is then stored once, not twice. It is also how a held message is
   * found again, so one sent without can't be held.
   */
  nonce?: string;
}

export class MessageEndpoint {
  constructor(private client: RESTClient) {}

  async getChannelPins(channelId: number): Promise<IGetChannelPinsResponse> {
    return this.client.get<IGetChannelPinsResponse>(`/message/channel/${channelId}/pins`);
  }

  async pinMessage(channelId: number, messageId: number): Promise<ICreatePinResponse> {
    return this.client.post<ICreatePinResponse>(`/message/channel/${channelId}/pin/${messageId}`);
  }

  async unpinMessage(channelId: number, messageId: number): Promise<IDeletePinResponse> {
    return this.client.delete<IDeletePinResponse>(`/message/channel/${channelId}/pin/${messageId}`);
  }

  /**
   * React to a message with either a unicode emoji or a custom one.
   * Reacting twice with the same emoji is a no-op, not an error.
   */
  async addReaction(
    channelId: number,
    messageId: number,
    reaction: IMessageReactionInput,
  ): Promise<IMessageReactionsResponse> {
    return this.client.put<IMessageReactionsResponse>(`/message/channel/${channelId}/${messageId}/reactions`, reaction);
  }

  /** Remove your own reaction. `emojiKey` is a grapheme or "custom:<id>". */
  async removeReaction(channelId: number, messageId: number, emojiKey: string): Promise<IMessageReactionsResponse> {
    return this.client.delete<IMessageReactionsResponse>(
      `/message/channel/${channelId}/${messageId}/reactions/${encodeURIComponent(emojiKey)}`,
    );
  }

  /**
   * Copy a message into another channel.
   * Content and attachments are copied, so the forward survives the original
   * being deleted.
   */
  async forwardMessage(channelId: number, messageId: number, targetChannelId: number): Promise<ISendMessageResponse> {
    return this.client.post<ISendMessageResponse>(`/message/channel/${channelId}/${messageId}/forward`, {
      targetChannelId,
    });
  }

  /**
   * Post a poll as a new message, in a server text channel or a group chat.
   * Needs `create_polls` as well as `send_messages`.
   */
  async createPoll(channelId: number, poll: IPollInput): Promise<ISendMessageResponse> {
    return this.client.post<ISendMessageResponse>(`/message/channel/${channelId}/poll`, poll);
  }

  /**
   * Replace your vote with these answers; an empty list takes it back.
   * Refused with `poll_closed` once the poll has ended.
   */
  async votePoll(channelId: number, messageId: number, optionIds: number[]): Promise<IMessagePollResponse> {
    return this.client.put<IMessagePollResponse>(`/message/channel/${channelId}/${messageId}/poll/votes`, {
      optionIds,
    });
  }

  /** Close voting now. For the poll's creator, or anyone who can delete others' messages. */
  async endPoll(channelId: number, messageId: number): Promise<IMessagePollResponse> {
    return this.client.post<IMessagePollResponse>(`/message/channel/${channelId}/${messageId}/poll/end`);
  }

  async getReactions(channelId: number, messageId: number): Promise<IMessageReactionsResponse> {
    return this.client.get<IMessageReactionsResponse>(`/message/channel/${channelId}/${messageId}/reactions`);
  }

  /**
   * A page of a channel's history, newest first. Page from a message held by
   * passing its `createdAt` and its id together (`beforeTimestamp` + `beforeId`,
   * or `afterTimestamp` + `afterId`): messages sharing that millisecond are
   * then ordered by id, so a page boundary between them skips none.
   */
  async getChannelMessages(
    channelId: number,
    params?: { limit?: number; beforeTimestamp?: number; beforeId?: number; afterTimestamp?: number; afterId?: number },
  ): Promise<IChannelMessagesResponse> {
    const queryParts: string[] = [];
    if (params?.limit) queryParts.push(`limit=${params.limit}`);
    if (params?.beforeTimestamp) queryParts.push(`beforeTimestamp=${params.beforeTimestamp}`);
    if (params?.beforeTimestamp && params.beforeId) queryParts.push(`beforeId=${params.beforeId}`);
    if (params?.afterTimestamp) queryParts.push(`afterTimestamp=${params.afterTimestamp}`);
    if (params?.afterTimestamp && params.afterId) queryParts.push(`afterId=${params.afterId}`);

    const queryString = queryParts.length > 0 ? `?${queryParts.join("&")}` : "";
    const url = `/message/channel/${channelId}${queryString}`;

    return this.client.get<IChannelMessagesResponse>(url);
  }

  /** search one channel's messages; `api.search.messages` searches everywhere */
  async searchChannel(
    channelId: number,
    query: string,
    options: ISearchMessagesOptions = {},
  ): Promise<ISearchMessagesResponse> {
    return this.client.get<ISearchMessagesResponse>(`/message/channel/${channelId}/search`, {
      params: searchMessagesParams(query, options),
      signal: options.signal,
    });
  }

  async getMessagesAround(channelId: number, messageId: number): Promise<IChannelMessagesResponse> {
    const url = `/message/channel/${channelId}/around/${messageId}`;
    return this.client.get<IChannelMessagesResponse>(url);
  }

  /**
   * Where the message with this GUID is, to open a link to it. Not found both
   * when there is no such message here and when the caller can't read it.
   */
  async locateMessage(guid: string): Promise<IMessageLocationResponse> {
    return this.client.get<IMessageLocationResponse>(`/message/guid/${encodeURIComponent(guid)}`);
  }

  /**
   * Send a message. With `queueIfUnreachable`, for clients that show held
   * messages: one for a channel on another instance that can't be reached
   * just now is held by the sender's instance instead of failing, and the
   * answer is then `queued` rather than `message`. The instance sends it as
   * soon as the other answers, and says what became of it over
   * `FEDERATION_QUEUED_MESSAGE_UPDATED`. Sending the same `nonce` again while
   * it waits answers with the same held message; after it failed, it is sent
   * or held afresh.
   */
  async sendMessage(params: ISendMessageParams & { queueIfUnreachable: true }): Promise<ISendOrQueueMessageResponse>;
  async sendMessage(params: ISendMessageParams & { queueIfUnreachable?: false }): Promise<ISendMessageResponse>;
  async sendMessage(
    params: ISendMessageParams & { queueIfUnreachable?: boolean },
  ): Promise<ISendMessageResponse | ISendOrQueueMessageResponse> {
    return this.client.post<ISendMessageResponse | ISendOrQueueMessageResponse>(
      `/message/channel/${params.channelId}`,
      {
        content: params.content,
        mediaIds: params.mediaIds,
        replyToMessageId: params.replyToMessageId,
        urgent: params.urgent,
        nonce: params.nonce,
        ...(params.queueIfUnreachable ? { queueIfUnreachable: true } : {}),
      },
    );
  }

  /** Discard a message of the caller's that their instance holds, or gave up on, for this channel. */
  async discardQueuedMessage(channelId: number, guid: string): Promise<IDiscardQueuedMessageResponse> {
    return this.client.delete<IDiscardQueuedMessageResponse>(
      `/message/channel/${channelId}/queued/${encodeURIComponent(guid)}`,
    );
  }

  /**
   * Shake the screens of the other people in a private channel, MSN-style.
   *
   * Rejected with `buzz_cooldown` if the sender buzzed this channel within the
   * last minute, and `buzz_not_allowed` outside a private channel.
   */
  async buzz(channelId: number): Promise<IBuzzResponse> {
    return this.client.post<IBuzzResponse>(`/message/channel/${channelId}/buzz`);
  }

  /**
   * Urgent messages the caller has not read yet.
   *
   * Fetched on startup so the reminder survives a reload; afterwards the socket
   * keeps the list current.
   */
  async getPendingUrgent(): Promise<IPendingUrgentResponse> {
    return this.client.get<IPendingUrgentResponse>(`/message/urgent`);
  }

  async editMessage(channelId: number, messageId: number, params: { content: string }): Promise<IEditMessageResponse> {
    return this.client.patch<IEditMessageResponse>(`/message/channel/${channelId}/${messageId}`, params);
  }

  async deleteMessage(channelId: number, messageId: number): Promise<IDeleteMessageResponse> {
    return this.client.delete<IDeleteMessageResponse>(`/message/channel/${channelId}/${messageId}`);
  }
}
