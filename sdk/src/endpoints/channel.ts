import { RESTClient } from "../client.js";

import {
  IChannelMessagesResponse,
  IChannelMembersResponse,
  ICreateChannelResponse,
  IUpdateChannelResponse,
  IDeleteChannelResponse,
  IPrivateChannelsResponse,
  IPrivateChannelVisibilityResponse,
  ISendMessageResponse,
  IUpdateCategoryResponse,
  ICreateCategoryResponse,
  IDeleteCategoryResponse,
  IServerChannelsResponse,
  IChannelPlacement,
  ICategoryPlacement,
} from "../types/index.js";

export class ChannelEndpoint {
  constructor(private client: RESTClient) {}

  async getChannelMembers(channelId: number): Promise<IChannelMembersResponse> {
    return this.client.get<IChannelMembersResponse>(`/channel/${channelId}/members`);
  }

  async createChannel(
    serverId: number,
    params: {
      name: string;
      type?: string;
      categoryId?: number;
      // a private channel is only visible to the roles in accessRoleIds
      isPrivate?: boolean;
      isNsfw?: boolean;
      accessRoleIds?: number[];
    },
  ): Promise<ICreateChannelResponse> {
    return this.client.post<ICreateChannelResponse>(`/channel/server/${serverId}`, params);
  }

  async updateChannel(
    serverId: number,
    channelId: number,
    params: {
      name?: string;
      description?: string | null;
      categoryId?: number | null;
      position?: number;
      isNsfw?: boolean;
      isPrivate?: boolean;
      // replaces the channel's access list
      accessRoleIds?: number[];
      // text channels; 0 turns it off
      slowModeSeconds?: number;
      // voice channels; 0 is no limit
      userLimit?: number;
      // copy the category's permissions onto the channel, and keep them in step
      syncWithCategory?: true;
    },
  ): Promise<IUpdateChannelResponse> {
    return this.client.patch<IUpdateChannelResponse>(`/channel/server/${serverId}/${channelId}`, params);
  }

  /**
   * A copy of a channel - its type, category, topic, limits and permissions -
   * placed just below it. Nothing said in it is copied.
   */
  async duplicateChannel(
    serverId: number,
    channelId: number,
    params: { name?: string } = {},
  ): Promise<ICreateChannelResponse> {
    return this.client.post<ICreateChannelResponse>(`/channel/server/${serverId}/${channelId}/duplicate`, params);
  }

  async deleteChannel(serverId: number, channelId: number): Promise<IDeleteChannelResponse> {
    return this.client.delete<IDeleteChannelResponse>(`/channel/server/${serverId}/${channelId}`);
  }

  async getPrivateChannels(): Promise<IPrivateChannelsResponse> {
    return this.client.get<IPrivateChannelsResponse>("/channel/private");
  }

  /** Set the shared name; an empty string restores participant names. */
  async renamePrivateChannel(channelId: number, name: string): Promise<ICreateChannelResponse> {
    return this.client.patch<ICreateChannelResponse>(`/channel/private/${channelId}`, { name });
  }

  /**
   * Start a conversation with people, by their GUIDs. Each must allow you to
   * message them ("Who can message me"); friends always can.
   */
  async createPrivateChannel(params: { userGuids: string[] }): Promise<ICreateChannelResponse> {
    return this.client.post<ICreateChannelResponse>("/channel/private", params);
  }

  /**
   * Bring people, by their GUIDs, into a conversation you are in; each must
   * allow you to message them. They can read everything said in it so far; a
   * conversation without that history is a new group, made with
   * createPrivateChannel. Answers with the conversation and its members as
   * they now are.
   */
  async addPrivateChannelMembers(channelId: number, params: { userGuids: string[] }): Promise<ICreateChannelResponse> {
    return this.client.post<ICreateChannelResponse>(`/channel/private/${channelId}/members`, params);
  }

  /** Your own GUID leaves. The final member must confirm deleting the conversation and its history. */
  async removePrivateChannelMember(
    channelId: number,
    userGuid: string,
    options: { deleteIfLast?: boolean } = {},
  ): Promise<void> {
    await this.client.delete(`/channel/private/${channelId}/members/${encodeURIComponent(userGuid)}`, {
      data: options,
    });
  }

  /** take a direct message out of your list (and its badge) until someone writes in it again */
  async hidePrivateChannel(channelId: number): Promise<IPrivateChannelVisibilityResponse> {
    return this.client.put<IPrivateChannelVisibilityResponse>(`/channel/private/${channelId}/hidden`);
  }

  async showPrivateChannel(channelId: number): Promise<IPrivateChannelVisibilityResponse> {
    return this.client.delete<IPrivateChannelVisibilityResponse>(`/channel/private/${channelId}/hidden`);
  }

  /**
   * Delete a direct message for yourself: it leaves your list and you are no
   * longer given anything said in it so far. The others keep their history,
   * and a new message brings it back with only what follows.
   */
  async deletePrivateChannelHistory(channelId: number): Promise<IPrivateChannelVisibilityResponse> {
    return this.client.delete<IPrivateChannelVisibilityResponse>(`/channel/private/${channelId}/history`);
  }

  /**
   * Move and reorder channels and categories in one request - what a drag in
   * the sidebar does. Answers with the channels and categories as the caller
   * now sees them.
   */
  async updateLayout(
    serverId: number,
    params: { channels?: IChannelPlacement[]; categories?: ICategoryPlacement[] },
  ): Promise<IServerChannelsResponse> {
    return this.client.put<IServerChannelsResponse>(`/channel/server/${serverId}/layout`, params);
  }

  async createCategory(serverId: number, params: { name: string }): Promise<ICreateCategoryResponse> {
    return this.client.post<ICreateCategoryResponse>(`/channel/server/${serverId}/categories`, params);
  }

  /**
   * Rename or move a category, or change who can see it. Access changes carry
   * over to every channel synced with it.
   */
  async updateCategory(
    serverId: number,
    categoryId: number,
    params: { name?: string; position?: number; isPrivate?: boolean; accessRoleIds?: number[] },
  ): Promise<IUpdateCategoryResponse> {
    return this.client.patch<IUpdateCategoryResponse>(`/channel/server/${serverId}/categories/${categoryId}`, params);
  }

  /** its channels stay, moved out of any category */
  async deleteCategory(serverId: number, categoryId: number): Promise<IDeleteCategoryResponse> {
    return this.client.delete<IDeleteCategoryResponse>(`/channel/server/${serverId}/categories/${categoryId}`);
  }
}
