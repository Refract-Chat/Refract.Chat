import database from "../../models";
const { ChannelCategory, Channel, Server, sequelize } = database;

import CategoryPermissionService from "./categoryPermission";
import { MAX_NAME_LENGTH } from "@refract-chat/sdk";
import { generateGuid } from "../lib/utils";

// category service does not perform any permissions checking!

export default class CategoryService {
  static async getById(categoryId: number) {
    return ChannelCategory.findByPk(categoryId);
  }

  /** a server's categories in order, each with its access list, as clients are sent them */
  static async getByServerId(serverId: number) {
    const categories = await ChannelCategory.findAll({
      where: { serverId },
      order: [
        ["position", "ASC"],
        ["id", "ASC"],
      ],
    });
    return CategoryPermissionService.withAccessRoleIds(categories);
  }

  static async create(payload: { serverId: number; name: string; position?: number }) {
    const maxPosition = await ChannelCategory.max("position", {
      where: { serverId: payload.serverId },
    });
    const nextPosition =
      typeof payload.position === "number"
        ? payload.position
        : typeof maxPosition === "number" && Number.isFinite(maxPosition)
          ? maxPosition + 1
          : 0;

    return ChannelCategory.create({
      guid: generateGuid("category"),
      serverId: payload.serverId,
      name: payload.name.trim(),
      position: nextPosition,
    });
  }

  static async update(categoryId: number, changes: Partial<any>) {
    const category = await ChannelCategory.findByPk(categoryId);
    if (!category) return null;

    if (changes.name) {
      changes.name = changes.name.trim();
    }

    await category.update(changes);
    return category;
  }

  /**
   * Delete a category. Its channels stay, out of any category: done here
   * rather than left to the foreign key, which not every database this runs on
   * enforces, and a channel pointing at a missing category shows nowhere.
   */
  static async delete(categoryId: number) {
    return sequelize.transaction(async (transaction: any) => {
      // they keep the permissions they were given, with no category left to follow
      await Channel.update({ categoryId: null, syncedWithCategory: false }, { where: { categoryId }, transaction });
      await CategoryPermissionService.forgetCategory(categoryId, transaction);
      const deleted = await ChannelCategory.destroy({ where: { id: categoryId }, transaction });
      return deleted > 0;
    });
  }

  /**
   * validate that category name is not empty and within length constraints
   */
  static validateCategoryName(name: string): { valid: boolean; error?: "name_required" | "invalid_parameters" } {
    if (!name || name.trim().length === 0) {
      return { valid: false, error: "name_required" };
    }
    if (name.trim().length > MAX_NAME_LENGTH) {
      return { valid: false, error: "invalid_parameters" };
    }
    return { valid: true };
  }

  /**
   * verify that a category belongs to a specific server
   */
  static async verifyCategoryBelongsToServer(categoryId: number, serverId: number): Promise<boolean> {
    const category = await ChannelCategory.findByPk(categoryId);
    return category ? category.serverId === serverId : false;
  }
}
