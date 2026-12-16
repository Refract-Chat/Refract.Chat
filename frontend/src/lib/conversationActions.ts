import { api, ChannelType, type IChannel, type IUserSimple } from "@refract-chat/sdk";

import { conversationStore } from "./stores/conversationStore.ts";
import { selectionStore } from "./stores/selectionStore.ts";

/**
 * Starting, hiding, growing and leaving direct messages and groups. Each
 * writes through the API, then puts the answer in
 * lib/stores/conversationStore, so the list is right here before the socket
 * event that tells the other members.
 *
 */

/** someone as the API names them: by GUID, with their local id for finding what is held here */
export type Person = Pick<IUserSimple, "id" | "guid">;

export const conversationActions = {
  /**
   * Open the direct message with these people, creating it if needed;
   * resolves to its channel id. Split from `getOrCreatePrivateChannel` so a
   * caller can act on the channel before opening it - the profile card sends
   * its message first, keeping the draft in place if that fails.
   */
  async createPrivateChannel(people: Person[]): Promise<number | null> {
    const channelId = await conversationActions.getOrCreatePrivateChannel(people);
    if (channelId !== null) {
      selectionStore.selectServer(null);
      selectionStore.selectChannel(channelId);
    }
    return channelId;
  },

  /** The direct message with these people, found or created, without opening it; resolves to its channel id. */
  async getOrCreatePrivateChannel(people: Person[]): Promise<number | null> {
    const selfId = conversationStore.selfId();
    if (!selfId) return null;

    const targets = [...new Map(people.filter((person) => person.id !== selfId).map((p) => [p.id, p])).values()];
    const targetUserIds = targets.map((person) => person.id);
    if (targetUserIds.length === 0) return null;

    // one already between exactly these people, in any order
    const requestedUserIds = [selfId, ...targetUserIds].sort();
    const matchingChannels = conversationStore.all().filter((channel) => {
      if (channel.type !== ChannelType.PRIVATE || !channel.members) return false;
      const channelUserIds = channel.members.map((member) => member.userId).sort();
      return (
        channelUserIds.length === requestedUserIds.length &&
        channelUserIds.every((id, index) => id === requestedUserIds[index])
      );
    });
    // Prefer the visible conversation when older duplicate records still exist.
    const existingChannel = matchingChannels.find((channel) => !channel.hiddenAt) ?? matchingChannels[0];

    if (existingChannel) {
      // opening a conversation you hid puts it back in your list
      if (existingChannel.hiddenAt) await conversationActions.setPrivateChannelHidden(existingChannel.id, false);
      return Number(existingChannel.id);
    }

    const res = await api.channel.createPrivateChannel({ userGuids: targets.map((person) => person.guid) });
    const newChannel = res.channel as IChannel;
    conversationStore.add(newChannel);
    return Number(newChannel.id);
  },

  /**
   * Take a direct message out of your own list, reading it, or put it back.
   * The next message anyone sends in it brings it back by itself.
   */
  async setPrivateChannelHidden(channelId: number, hidden: boolean): Promise<void> {
    const before = conversationStore.get(channelId)?.hiddenAt ?? null;
    const setHiddenAt = (hiddenAt: string | null) =>
      conversationStore.update(channelId, (channel) => ({ ...channel, hiddenAt }));
    // out of the list at once; the server's answer, or its socket event, settles it
    setHiddenAt(hidden ? new Date().toISOString() : null);
    try {
      const response = hidden
        ? await api.channel.hidePrivateChannel(channelId)
        : await api.channel.showPrivateChannel(channelId);
      setHiddenAt(response.hiddenAt);
    } catch (error) {
      setHiddenAt(before);
      throw error;
    }
  },

  /** Bring people into a conversation, with everything said in it so far. */
  async addPrivateChannelMembers(channelId: number, people: Person[]): Promise<void> {
    const { channel } = await api.channel.addPrivateChannelMembers(channelId, {
      userGuids: people.map((person) => person.guid),
    });
    // the socket brings the same; this keeps the member list right if it is slow
    if ((channel as IChannel).members) conversationStore.add({ ...(channel as IChannel), id: channelId });
  },

  /** Leave a private conversation; deleting it as the last member requires explicit consent. */
  async leavePrivateChannel(channelId: number, selfGuid: string, deleteIfLast = false): Promise<void> {
    await api.channel.removePrivateChannelMember(channelId, selfGuid, { deleteIfLast });
    conversationStore.remove(channelId);
  },
};
