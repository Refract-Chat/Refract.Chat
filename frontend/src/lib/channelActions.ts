import { toast } from "sonner";
import { api, ChannelType, toApiErrorResponse, type IChannel, type IChannelCategory } from "@refract-chat/sdk";

import { placeWithinCategories } from "./channelLayout";
import { channelStore } from "./stores/channelStore";

/** who can see a server channel: see IChannel.isPrivate */
export interface IChannelAccess {
  isPrivate?: boolean;
  accessRoleIds?: number[];
}

/** what the channel settings can change; access needs update_roles as well as update_channels */
export interface IChannelUpdate extends IChannelAccess {
  isNsfw?: boolean;
  name?: string;
  // the topic shown under the channel name
  description?: string | null;
  categoryId?: number | null;
  // text channels; 0 is off
  slowModeSeconds?: number;
  // voice channels; 0 is no limit
  userLimit?: number;
  // take the category's permissions, and follow them from now on
  syncWithCategory?: true;
}

const layoutFailed = (error: unknown) => {
  const detail = toApiErrorResponse(error).message;
  toast.error(`Couldn't save the channel order.${detail ? ` ${detail}` : " Try again."}`);
};

/**
 * Changing a server's channels and categories. Each writes through the API,
 * then puts the answer in lib/stores/channelStore, so the editor's own lists
 * are current even before the SERVER_CHANNELS_UPDATED that tells everyone.
 */
export const channelActions = {
  /** the new channel is not opened: opening a voice channel joins its call */
  async createChannel(
    serverId: number,
    categoryId: number | null,
    name: string,
    type: "text" | "voice",
    access?: IChannelAccess,
  ): Promise<void> {
    const res = await api.channel.createChannel(serverId, {
      categoryId: categoryId || undefined,
      name,
      type: type === "text" ? ChannelType.SERVER_TEXT : ChannelType.SERVER_VOICE,
      ...(access?.isPrivate !== undefined ? { isPrivate: access.isPrivate } : {}),
      ...(access?.accessRoleIds ? { accessRoleIds: access.accessRoleIds } : {}),
    });
    // the socket update usually lands first; it is not added twice
    channelStore.add(serverId, res.channel as unknown as IChannel);
  },

  async updateChannel(channelId: number, updates: IChannelUpdate): Promise<void> {
    const serverId = channelStore.serverOf(channelId);
    if (!serverId) return;
    const res = await api.channel.updateChannel(serverId, channelId, updates);
    channelStore.update(serverId, res.channel as unknown as IChannel);
  },

  async deleteChannel(channelId: number): Promise<void> {
    const serverId = channelStore.serverOf(channelId);
    if (!serverId) return;
    await api.channel.deleteChannel(serverId, channelId);
    channelStore.remove(serverId, channelId);
  },

  /** a copy of a channel just below it; resolves to the copy */
  async duplicateChannel(channelId: number, name?: string): Promise<IChannel | null> {
    const serverId = channelStore.serverOf(channelId);
    if (!serverId) return null;
    const res = await api.channel.duplicateChannel(serverId, channelId, name ? { name } : {});
    const copy = res.channel as unknown as IChannel;
    channelStore.add(serverId, copy);
    return copy;
  },

  // Categories: the layout is read back after each change, as the socket
  // event that carries everyone's view may arrive after the editor looks

  async createCategory(serverId: number, name: string): Promise<void> {
    await api.channel.createCategory(serverId, { name });
    await channelStore.reload(serverId);
  },

  async renameCategory(categoryId: number, name: string): Promise<void> {
    const serverId = channelStore.serverOfCategory(categoryId);
    if (!serverId) return;
    await api.channel.updateCategory(serverId, categoryId, { name });
    await channelStore.reload(serverId);
  },

  /** its channels stay, moved out of any category */
  async deleteCategory(categoryId: number): Promise<void> {
    const serverId = channelStore.serverOfCategory(categoryId);
    if (!serverId) return;
    await api.channel.deleteCategory(serverId, categoryId);
    await channelStore.reload(serverId);
  },

  /**
   * Put channels where a drag in the sidebar or Server Settings left them,
   * and keep them there.
   *
   * `newChannels` is one server's channel list in its new order, a moved
   * channel carrying its new category if it changed. Positions count within
   * each category, as the server numbers a new channel, and every view orders
   * by category first (arrangeServerChannels). The complete desired order is
   * kept, so a later queued save also recovers moves whose earlier request
   * failed.
   */
  async reorderChannels(newChannels: readonly IChannel[]): Promise<void> {
    const serverId = newChannels.find((channel) => channel.serverId)?.serverId;
    if (!serverId) return;
    const placed = placeWithinCategories(newChannels);
    const previousById = new Map(channelStore.get(serverId).channels.map((channel) => [channel.id, channel]));
    const moved = placed.some((channel) => {
      const previous = previousById.get(channel.id);
      return (
        !previous || (previous.categoryId ?? null) !== channel.categoryId || previous.position !== channel.position
      );
    });
    if (!moved) return;
    await channelStore.saveLayout(serverId, { channels: placed }, layoutFailed);
  },

  /** Put one server's categories in the order a sidebar drag left them, and keep them there. */
  async reorderCategories(newCategories: readonly IChannelCategory[]): Promise<void> {
    const serverId = newCategories.find((category) => category.serverId)?.serverId;
    if (!serverId) return;
    const placed = newCategories.map((category, position) => ({ ...category, position }));
    const previousById = new Map(channelStore.get(serverId).categories.map((category) => [category.id, category]));
    if (!placed.some((category) => previousById.get(category.id)?.position !== category.position)) return;
    await channelStore.saveLayout(serverId, { categories: placed }, layoutFailed);
  },

  /** set or clear a channel-specific permission override for a role */
  async setChannelRoleOverride(
    serverId: number,
    channelId: number,
    roleId: number,
    allow: Record<string, boolean>,
    deny: Record<string, boolean>,
  ): Promise<void> {
    try {
      await api.role.setChannelRoleOverride(serverId, channelId, roleId, allow, deny);
    } catch (error) {
      console.error("failed to set channel role override", error);
      throw error;
    }
  },
};
