import RoleOverrideService from "./roleOverride";

import database from "../../models";
import PermissionService from "./permission";

const { CategoryServerRole, ChannelServerRole, ChannelCategory, Channel, sequelize } = database;

/**
 * A category's own access list and role overrides, and the channels that
 * follow them.
 *
 * Channels do not read their category's permissions when permissions are
 * worked out. A channel synced with its category (`Channel.syncedWithCategory`)
 * is given copies instead, whenever the category changes. Working out what a
 * member can do therefore never looks further than the channel, and a channel
 * that stops following its category keeps the permissions it had.
 */
export default class CategoryPermissionService {
  /** categoryId -> ids of the roles with an entry for it (on a private category, its access list) */
  static async getAccessRoleIds(categoryIds: number[]): Promise<Map<number, number[]>> {
    const byCategory = new Map<number, number[]>();
    if (categoryIds.length === 0) return byCategory;
    const rows = await CategoryServerRole.findAll({
      where: { categoryId: categoryIds },
      attributes: ["categoryId", "roleId"],
    });
    for (const row of rows) {
      const roleIds = byCategory.get(row.categoryId) ?? [];
      roleIds.push(row.roleId);
      byCategory.set(row.categoryId, roleIds);
    }
    return byCategory;
  }

  /** categories with their access lists, as clients are sent them */
  static async withAccessRoleIds(categories: any[]): Promise<any[]> {
    const accessRoleIds = await this.getAccessRoleIds(categories.map((category) => category.id));
    return categories.map((category) => {
      const plain = typeof category.toJSON === "function" ? category.toJSON() : category;
      return { ...plain, accessRoleIds: accessRoleIds.get(category.id) ?? [] };
    });
  }

  static async listOverrides(categoryId: number) {
    return RoleOverrideService.list(CategoryServerRole, { categoryId });
  }

  static async getOverride(categoryId: number, roleId: number) {
    return CategoryServerRole.findOne({ where: { categoryId, roleId } });
  }

  /**
   * Set a role's override for a category. As on a channel, a row that allows
   * and denies nothing is removed unless the category is private, where it is
   * also the role's place on the access list.
   */
  static async setOverride(
    serverId: number,
    categoryId: number,
    roleId: number,
    allowMask: bigint,
    denyMask: bigint,
    categoryIsPrivate: boolean,
  ) {
    await RoleOverrideService.set(
      CategoryServerRole,
      { serverId, categoryId },
      roleId,
      allowMask,
      denyMask,
      categoryIsPrivate,
    );
  }

  /** make `roleIds` exactly the roles on a category's access list; a role taken off loses its override */
  static async setAccessRoles(serverId: number, categoryId: number, roleIds: number[]) {
    const category = await ChannelCategory.findOne({ where: { id: categoryId, serverId }, attributes: ["isPrivate"] });
    await RoleOverrideService.setAccessRoles(
      CategoryServerRole,
      { serverId, categoryId },
      roleIds,
      !!category?.isPrivate,
    );
  }

  /**
   * Give channels their category's privacy and role entries, replacing their
   * own. With `channelIds`, those channels are synced - and from then on
   * follow the category; without, every channel already following it is.
   * Returns the channels changed.
   */
  static async syncChannels(serverId: number, categoryId: number, channelIds?: number[]): Promise<number[]> {
    const category = await ChannelCategory.findByPk(categoryId, { attributes: ["id", "serverId", "isPrivate"] });
    if (!category || category.serverId !== serverId) return [];

    const channels = await Channel.findAll({
      where: channelIds ? { id: channelIds, serverId, categoryId } : { serverId, categoryId, syncedWithCategory: true },
      attributes: ["id"],
    });
    const ids: number[] = channels.map((channel) => channel.id);
    if (ids.length === 0) return [];

    const rows = await CategoryServerRole.findAll({ where: { categoryId } });

    await sequelize.transaction(async (transaction: any) => {
      await Channel.update(
        { isPrivate: !!category.isPrivate, syncedWithCategory: true },
        { where: { id: ids }, transaction },
      );
      await ChannelServerRole.destroy({ where: { channelId: ids }, transaction });
      const copies = ids.flatMap((channelId) =>
        rows.map((row) => ({
          serverId,
          channelId,
          roleId: row.roleId,
          allowPermissionMask: row.allowPermissionMask,
          denyPermissionMask: row.denyPermissionMask,
        })),
      );
      if (copies.length) await ChannelServerRole.bulkCreate(copies, { transaction });
    });

    await Promise.all(ids.map((channelId) => PermissionService.invalidateChannelPermissions(serverId, channelId)));
    return ids;
  }

  /** a channel given its own permissions stops following its category */
  static async unsync(channelIds: number[], transaction?: any) {
    if (channelIds.length === 0) return;
    await Channel.update({ syncedWithCategory: false }, { where: { id: channelIds }, transaction });
  }

  /** what a category takes with it when deleted; its channels stay, their own permissions intact */
  static async forgetCategory(categoryId: number, transaction?: any) {
    await CategoryServerRole.destroy({ where: { categoryId }, transaction });
  }
}
