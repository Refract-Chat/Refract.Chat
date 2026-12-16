import { api, formatUserAddress, parseUserAddress } from "@refract-chat/sdk";

import type { Person } from "./conversationActions";
import { friendStore } from "./stores/friendStore";
import { reportFailure } from "./reportFailure";

/**
 * Making, answering and ending friendships, and blocking. Each writes through
 * the API, then reads the lists it changed again into lib/stores/friendStore,
 * so the change shows here without waiting for the socket.
 */
export const friendActions = {
  /** a username here, an address (alice@other.example) or a GUID */
  async addFriend(username: string): Promise<void> {
    try {
      const query = username.trim().replace(/^@/, "");
      // an address or GUID is looked up on that person's own instance
      const searchResult = await api.user.searchUsers(query);
      const address = parseUserAddress(query);
      const wanted = (address ? formatUserAddress(address.username, address.instance) : query).toLowerCase();

      // usernames are unique per instance and compared ignoring case; someone on this
      // instance named by its own address comes back under their bare username
      const targetUser = searchResult.users?.find(
        (user) =>
          user.guid === query ||
          user.username.toLowerCase() === wanted ||
          (!!address && !user.instance && user.username.toLowerCase() === address.username.toLowerCase()),
      );
      if (!targetUser) {
        throw new Error("User not found");
      }

      await friendActions.sendFriendRequest(targetUser);
    } catch (error: any) {
      console.error("Failed to send friend request:", error);
      throw error;
    }
  },

  /** ask someone already known, e.g. from a right-click menu */
  async sendFriendRequest(person: Person): Promise<void> {
    await api.friends.sendFriendRequest(person.guid);
    // the outgoing list is what shows the request as pending
    await friendStore.refreshRequests();
  },

  async removeFriend(userId: number): Promise<void> {
    const friendship = friendStore.findWith(userId);
    if (!friendship) return;

    // optimistic, then reconciled by the reload below
    friendStore.removeFriend(friendship.id);

    try {
      await api.friends.removeFriendship(friendship.id);
    } catch (error) {
      reportFailure(error, "Couldn't remove that friend.");
    } finally {
      await friendStore.refreshFriends();
    }
  },

  async blockUser(person: Person): Promise<void> {
    try {
      await api.friends.blockUser(person.guid);
    } catch (error) {
      reportFailure(error, "Couldn't block them.");
    } finally {
      // blocking rewrites whichever friendship row already existed, so the
      // local lists are rebuilt from the server rather than guessed at
      await friendStore.refreshFriends();
      await friendStore.refreshRequests();
    }
  },

  async unblockUser(person: Person): Promise<void> {
    try {
      await api.friends.unblockUser(person.guid);
    } catch (error) {
      reportFailure(error, "Couldn't unblock them.");
    } finally {
      await friendStore.refreshFriends();
      await friendStore.refreshRequests();
    }
  },

  /** read requests both ways and blocks again */
  loadFriendRequests: (): Promise<void> => friendStore.refreshRequests(),

  async acceptFriendRequest(friendshipId: number): Promise<void> {
    try {
      await api.friends.acceptFriendRequest(friendshipId);
      // the socket's friend:accept says so too, but the new friend should be
      // listed (and messageable) as soon as this returns, not when it arrives
      await Promise.all([friendStore.refreshRequests(), friendStore.refreshFriends()]);
    } catch (error) {
      console.error("Failed to accept friend request:", error);
      throw error;
    }
  },

  async rejectFriendRequest(friendshipId: number): Promise<void> {
    try {
      await api.friends.rejectFriendRequest(friendshipId);
      await friendStore.refreshRequests();
    } catch (error) {
      console.error("Failed to reject friend request:", error);
      throw error;
    }
  },

  /**
   * Withdraw a request you sent.
   *
   * Deleting the row rather than rejecting it: reject is the recipient's
   * verdict and leaves a record, while a sender changing their mind should
   * leave nothing behind and let either side ask again later.
   */
  async cancelFriendRequest(friendshipId: number): Promise<void> {
    try {
      await api.friends.removeFriendship(friendshipId);
      await friendStore.refreshRequests();
    } catch (error) {
      console.error("Failed to cancel friend request:", error);
      throw error;
    }
  },
};
