import CategoryService from "../services/category";
import CategoryPermissionService from "../services/categoryPermission";
import ChannelService from "../services/channel";
import AccessAnnounceService from "../services/accessAnnounce";
import ChannelReadService from "../services/channelRead";
import AuditLogService from "../services/auditLog";
import ChannelController from "./channel";

import { sendSuccess, sendError } from "../lib/responseHelper";
import { ICreateCategoryResponse, IUpdateCategoryResponse, IDeleteCategoryResponse } from "@refract-chat/sdk";

/** the category as clients are sent it, access list included */
const withAccess = async (category: any) => (await CategoryPermissionService.withAccessRoleIds([category]))[0];

export default class CategoryController {
  /**
   * create a new category in a server
   */
  static createCategory = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const serverId = parseInt(request.params.serverId);
      const { name } = request.body;

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      // validate category name
      const nameValidation = CategoryService.validateCategoryName(name);
      if (!nameValidation.valid) {
        return sendError(response, nameValidation.error || "invalid_parameters");
      }

      const category = await CategoryService.create({
        serverId,
        name: name.trim(),
      });

      // each member gets the channel structure as they can see it
      await ChannelService.emitServerChannelsUpdated(serverId);
      await AuditLogService.record(serverId, userId, "category_create", {
        type: "category",
        id: category.id,
        name: category.name,
      });

      return sendSuccess<ICreateCategoryResponse>(response, { category: await withAccess(category) }, 201);
    } catch (error) {
      next(error);
    }
  };

  /**
   * Update a category: rename or move it, or change who can see it. A change
   * of access is copied onto every channel that follows the category.
   */
  static updateCategory = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const categoryId = parseInt(request.params.categoryId);
      const { name, position } = request.body;

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      if (isNaN(categoryId)) {
        return sendError(response, "invalid_category_id");
      }

      // verify category belongs to server
      const belongs = await CategoryService.verifyCategoryBelongsToServer(categoryId, serverId);
      if (!belongs) {
        return sendError(response, "category_not_found", undefined, 404);
      }

      // validate category name if provided
      if (name) {
        const nameValidation = CategoryService.validateCategoryName(name);
        if (!nameValidation.valid) {
          return sendError(response, nameValidation.error || "invalid_parameters");
        }
      }

      const currentAccess = (await CategoryPermissionService.getAccessRoleIds([categoryId])).get(categoryId) ?? [];
      const access = await ChannelController.readAccessChange(request, serverId, currentAccess);
      if ("error" in access) {
        return sendError(response, access.error.code, access.error.message, access.error.status);
      }
      const changesAccess = access.change.isPrivate !== undefined || access.change.accessRoleIds !== undefined;

      const categoryUpdates: Record<string, any> = {};

      if (name !== undefined) {
        categoryUpdates.name = name?.trim();
      }

      if (position !== undefined) {
        const parsedPosition = Number(position);
        if (!Number.isInteger(parsedPosition) || parsedPosition < 0) {
          return sendError(response, "invalid_parameters");
        }

        categoryUpdates.position = parsedPosition;
      }

      if (access.change.isPrivate !== undefined) categoryUpdates.isPrivate = access.change.isPrivate;

      const before = await CategoryService.getById(categoryId);
      // opening the category's channels up lets people in who have none of their history
      const category = await ChannelReadService.applyAccessChange(serverId, changesAccess ? null : [], async () => {
        const updated = await CategoryService.update(categoryId, categoryUpdates);
        if (!updated) return null;
        if (access.change.accessRoleIds) {
          await CategoryPermissionService.setAccessRoles(serverId, categoryId, access.change.accessRoleIds);
        }
        if (changesAccess) await CategoryPermissionService.syncChannels(serverId, categoryId);
        return updated;
      });
      if (!category) {
        return sendError(response, "category_not_found", undefined, 404);
      }

      // each member gets the channel structure as they can see it
      await ChannelService.emitServerChannelsUpdated(serverId);
      if (changesAccess) await AccessAnnounceService.accessChanged(serverId, null);

      const details: Record<string, unknown> = {};
      if (categoryUpdates.name !== undefined && categoryUpdates.name !== before?.name) {
        details.name = { from: before?.name, to: categoryUpdates.name };
      }
      if (access.change.isPrivate !== undefined && access.change.isPrivate !== !!before?.isPrivate) {
        details.isPrivate = access.change.isPrivate;
      }
      if (access.change.accessRoleIds) details.accessRoleIds = access.change.accessRoleIds;
      if (Object.keys(details).length > 0) {
        await AuditLogService.record(
          serverId,
          request.user!.id,
          "category_update",
          { type: "category", id: categoryId, name: category.name },
          details,
        );
      }

      return sendSuccess<IUpdateCategoryResponse>(response, { category: await withAccess(category) });
    } catch (error) {
      next(error);
    }
  };

  /**
   * delete a category
   */
  static deleteCategory = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const categoryId = parseInt(request.params.categoryId);

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      if (isNaN(categoryId)) {
        return sendError(response, "invalid_category_id");
      }

      // verify category belongs to server
      const belongs = await CategoryService.verifyCategoryBelongsToServer(categoryId, serverId);
      if (!belongs) {
        return sendError(response, "category_not_found", undefined, 404);
      }

      const category = await CategoryService.getById(categoryId);
      const deleted = await CategoryService.delete(categoryId);
      if (!deleted) {
        return sendError(response, "category_not_found", undefined, 404);
      }

      // each member gets the channel structure as they can see it
      await ChannelService.emitServerChannelsUpdated(serverId);
      await AuditLogService.record(serverId, request.user!.id, "category_delete", {
        type: "category",
        id: categoryId,
        name: category?.name,
      });

      return sendSuccess<IDeleteCategoryResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };
}
