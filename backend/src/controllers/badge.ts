import {
  IBadgeHolderResponse,
  IBadgeHoldersResponse,
  IBadgeResponse,
  IBadgesResponse,
  INSTANCE_BADGE_SCOPE,
} from "@refract-chat/sdk";

import BadgeService from "../services/badge";
import { sendError, sendSuccess } from "../lib/responseHelper";

const parseId = (value: unknown): number | null => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/**
 * Creating badges and handing them out.
 *
 * Routes under a server id are guarded by membership and `manage_badges` in
 * the router. Routes under a badge id look the badge up first and check the
 * permission its own scope needs, so an instance badge cannot be edited
 * through a server someone happens to manage.
 */
export default class BadgeController {
  static listServer = async (request, response, next) => {
    try {
      const badges = await BadgeService.list(Number(request.params.serverId));
      return sendSuccess<IBadgesResponse>(response, { badges });
    } catch (error) {
      next(error);
    }
  };

  static createServer = async (request, response, next) => {
    try {
      const badge = await BadgeService.create(Number(request.params.serverId), request.body, request.user.id);
      return sendSuccess<IBadgeResponse>(response, { badge }, 201);
    } catch (error) {
      next(error);
    }
  };

  static listInstance = async (_request, response, next) => {
    try {
      const badges = await BadgeService.list(INSTANCE_BADGE_SCOPE);
      return sendSuccess<IBadgesResponse>(response, { badges });
    } catch (error) {
      next(error);
    }
  };

  static createInstance = async (request, response, next) => {
    try {
      const badge = await BadgeService.create(INSTANCE_BADGE_SCOPE, request.body, request.user.id);
      return sendSuccess<IBadgeResponse>(response, { badge }, 201);
    } catch (error) {
      next(error);
    }
  };

  /** the badge named in the path, if it exists and the caller may manage it; otherwise responds */
  private static async loadManaged(request, response): Promise<any | null> {
    const badgeId = parseId(request.params.badgeId);
    if (!badgeId) {
      sendError(response, "invalid_parameters", "That isn't a badge id.");
      return null;
    }
    const badge = await BadgeService.get(badgeId);
    if (!badge) {
      sendError(response, "not_found", "That badge no longer exists.", 404);
      return null;
    }
    if (!(await BadgeService.canManage(badge.serverId, request.user))) {
      sendError(response, "insufficient_permissions", "You can't manage this badge.", 403);
      return null;
    }
    return badge;
  }

  static update = async (request, response, next) => {
    try {
      const badge = await BadgeController.loadManaged(request, response);
      if (!badge) return;
      const updated = await BadgeService.update(badge, request.body, request.user.id);
      return sendSuccess<IBadgeResponse>(response, { badge: updated });
    } catch (error) {
      next(error);
    }
  };

  static remove = async (request, response, next) => {
    try {
      const badge = await BadgeController.loadManaged(request, response);
      if (!badge) return;
      await BadgeService.delete(badge, request.user.id);
      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };

  static listHolders = async (request, response, next) => {
    try {
      const badge = await BadgeController.loadManaged(request, response);
      if (!badge) return;
      return sendSuccess<IBadgeHoldersResponse>(response, { holders: await BadgeService.listHolders(badge.id) });
    } catch (error) {
      next(error);
    }
  };

  static assign = async (request, response, next) => {
    try {
      const badge = await BadgeController.loadManaged(request, response);
      if (!badge) return;
      const userId = parseId(request.params.userId);
      if (!userId) return sendError(response, "invalid_user_id");
      const holder = await BadgeService.assign(badge, userId, request.user.id, request.body?.reason);
      return sendSuccess<IBadgeHolderResponse>(response, { holder });
    } catch (error) {
      next(error);
    }
  };

  static unassign = async (request, response, next) => {
    try {
      const badge = await BadgeController.loadManaged(request, response);
      if (!badge) return;
      const userId = parseId(request.params.userId);
      if (!userId) return sendError(response, "invalid_user_id");
      if (!(await BadgeService.unassign(badge, userId, request.user.id))) {
        return sendError(response, "not_found", "They don't have that badge.", 404);
      }
      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };
}
