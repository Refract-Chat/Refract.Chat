import { RESTClient } from "../client.js";
import { IChannelReadStateResponse, IChannelUnreadCountsResponse, IMarkServerReadResponse } from "../types/index.js";

export class ReadEndpoint {
  constructor(private client: RESTClient) {}

  async updateReadPosition(channelId: number, lastReadMessageId: number): Promise<IChannelReadStateResponse> {
    return this.client.post<IChannelReadStateResponse>(`/read/${channelId}`, {
      lastReadMessageId,
    });
  }

  async getReadState(channelId: number): Promise<IChannelReadStateResponse> {
    return this.client.get<IChannelReadStateResponse>(`/read/${channelId}`);
  }

  async markAllAsRead(channelId: number): Promise<IChannelReadStateResponse> {
    return this.client.post<IChannelReadStateResponse>(`/read/${channelId}/mark-all`);
  }

  /** mark every channel you can see in a server as read */
  async markServerAsRead(serverId: number): Promise<IMarkServerReadResponse> {
    return this.client.post<IMarkServerReadResponse>(`/read/server/${serverId}/mark-all`);
  }

  async getChannelUnreadCounts(serverId?: number): Promise<IChannelUnreadCountsResponse> {
    let url = `/read`;
    if (serverId) {
      url += `?serverId=${serverId}`;
    }
    return this.client.get<IChannelUnreadCountsResponse>(url);
  }
}
