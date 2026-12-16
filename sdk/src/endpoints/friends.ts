import { RESTClient } from "../client.js";
import {
  IGetUserFriendsResponse,
  IGetIncomingFriendsResponse,
  IGetOutgoingFriendsResponse,
  IGetBlockedUsersResponse,
  ISendFriendRequestResponse,
  IAcceptFriendRequestResponse,
  IRejectFriendRequestResponse,
  IRemoveFriendshipResponse,
  IBlockUserResponse,
  IUnblockUserResponse,
} from "../types/index.js";

export class FriendsEndpoint {
  constructor(private client: RESTClient) {}

  async getFriends(): Promise<IGetUserFriendsResponse> {
    return this.client.get<IGetUserFriendsResponse>("/friends");
  }

  async getIncomingFriendRequests(): Promise<IGetIncomingFriendsResponse> {
    return this.client.get<IGetIncomingFriendsResponse>("/friends/requests/incoming");
  }

  async getOutgoingFriendRequests(): Promise<IGetOutgoingFriendsResponse> {
    return this.client.get<IGetOutgoingFriendsResponse>("/friends/requests/outgoing");
  }

  async getBlockedUsers(): Promise<IGetBlockedUsersResponse> {
    return this.client.get<IGetBlockedUsersResponse>("/friends/blocked");
  }

  /** ask someone, by their GUID, to be friends; refused unless their search setting lets you find them */
  async sendFriendRequest(recipientGuid: string): Promise<ISendFriendRequestResponse> {
    return this.client.post<ISendFriendRequestResponse>("/friends/request", { recipientGuid });
  }

  async acceptFriendRequest(friendshipId: number): Promise<IAcceptFriendRequestResponse> {
    return this.client.patch<IAcceptFriendRequestResponse>(`/friends/${friendshipId}/accept`);
  }

  async rejectFriendRequest(friendshipId: number): Promise<IRejectFriendRequestResponse> {
    return this.client.patch<IRejectFriendRequestResponse>(`/friends/${friendshipId}/reject`);
  }

  async removeFriendship(friendshipId: number): Promise<IRemoveFriendshipResponse> {
    return this.client.delete<IRemoveFriendshipResponse>(`/friends/${friendshipId}`);
  }

  async blockUser(userGuid: string): Promise<IBlockUserResponse> {
    return this.client.post<IBlockUserResponse>("/friends/block", { blockedGuid: userGuid });
  }

  async unblockUser(userGuid: string): Promise<IUnblockUserResponse> {
    return this.client.delete<IUnblockUserResponse>(`/friends/blocked/${encodeURIComponent(userGuid)}`);
  }
}
