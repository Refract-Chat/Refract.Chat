import { Request, Response, NextFunction } from "express";

import { ChannelPermission, ServerPermission, hasChannelPermission, hasServerPermission } from "@refract-chat/sdk";
import { sendError } from "../lib/responseHelper";
import { appLogger } from "./logging";

import PermissionService from "../services/permission";
import ServerMemberService from "../services/serverMember";
import ChannelService from "../services/channel";

import database from "../../models";
const { Server, Channel } = database;

/**
 * middleware to require instance admin or mod role
 * checks instanceRole on user object (must be "ADMIN" or "MOD")
 */
export function requireInstanceRole(...allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;
      if (!user) {
        appLogger.warn("[ROLE DEBUG] Instance Role Check - DENIED (No User)", {
          action: "instance_role_check",
          requiredRoles: allowedRoles,
          result: "FAIL",
        });
        return sendError(res, "unauthorized", undefined, 401);
      }

      const userRole = user.instanceRole || "USER";
      const userName = user.username || "unknown";

      if (!allowedRoles.includes(userRole)) {
        appLogger.warn("[ROLE DEBUG] Instance Role Check - DENIED", {
          action: "instance_role_check",
          userName,
          userId: user.id,
          requiredRoles: allowedRoles,
          userRole,
          result: "FAIL",
        });
        return sendError(res, "insufficient_permissions", undefined, 403);
      }

      appLogger.info("[ROLE DEBUG] Instance Role Check - ALLOWED", {
        action: "instance_role_check",
        userName,
        userId: user.id,
        requiredRoles: allowedRoles,
        userRole,
        result: "PASS",
      });

      next();
    } catch (error) {
      next(error);
    }
  };
}

export interface IPermissionRouteOptions {
  /**
   * The route works on servers and channels another instance owns, by passing
   * the change on to that instance or by touching only the caller's own state
   * here. Any other change to someone else's server is refused: our copy is
   * read-only, and would be overwritten by the owner's next snapshot.
   */
  allowRemote?: boolean;
}

/**
 * Refuse a change to a copy of another instance's server or channel, unless
 * the route says it handles those. Reads always pass. True when refused.
 */
function refusedRemoteChange(
  req: Request,
  res: Response,
  target: { instanceId?: number | null } | null | undefined,
  options: IPermissionRouteOptions,
): boolean {
  if (!target?.instanceId || req.method === "GET" || req.method === "HEAD" || options.allowRemote) return false;
  sendError(res, "remote_object_readonly", undefined, 409);
  return true;
}

/**
 * For routes that check their own permissions but must never act on another
 * instance's server or channel - moderation, moving people between calls.
 * Our copy can't be changed: the owner decides, and its next snapshot wins.
 */
export function localOnly(params: { server?: string; channel?: string }) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const serverId = params.server ? Number(req.params[params.server]) : NaN;
      const channelId = params.channel ? Number(req.params[params.channel]) : NaN;
      const target = Number.isSafeInteger(serverId)
        ? await Server.findByPk(serverId, { attributes: ["instanceId"] })
        : Number.isSafeInteger(channelId)
          ? await Channel.findByPk(channelId, { attributes: ["instanceId"] })
          : null;
      if (target?.instanceId) return sendError(res, "remote_object_readonly", undefined, 409);
      next();
    } catch (error) {
      next(error);
    }
  };
}

// adds `req.serverMembership`
export function requireServerMembership(paramName: string = "serverId", options: IPermissionRouteOptions = {}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.id;
      const serverId = parseInt(req.params[paramName] || req.body[paramName]);

      if (isNaN(serverId)) {
        return sendError(res, "invalid_server_id");
      }

      const membership = await ServerMemberService.checkMembership(serverId, userId);
      if (!membership) {
        return sendError(res, "insufficient_permissions", undefined, 403);
      }
      if (
        req.method !== "GET" &&
        refusedRemoteChange(req, res, await Server.findByPk(serverId, { attributes: ["instanceId"] }), options)
      ) {
        return;
      }

      // attach membership to request for downstream use
      appLogger.debug("DEBUG requireServerMembership", { userId, serverId, membership });
      req.serverMembership = membership;
      next();
    } catch (error) {
      appLogger.error("Error in requireServerMembership middleware:", error);
      next(error);
    }
  };
}

// checks server-level permissions by merging all roles a user has in that server
export function serverPermissionsRequired(
  required: ServerPermission[],
  serverIdParam: string = "serverId",
  options: IPermissionRouteOptions = {},
) {
  return async (req, res, next) => {
    try {
      const userId = req.user?.id;
      const userName = req.user?.username || "unknown";
      const serverId = req.params[serverIdParam] || req.body[serverIdParam];
      const instanceRole = req.user?.instanceRole || "USER";

      if (!userId || !serverId) {
        return sendError(res, "unauthorized", undefined, 401);
      }
      // checked before the admin bypass: no one here may change another instance's server
      if (
        req.method !== "GET" &&
        refusedRemoteChange(req, res, await Server.findByPk(serverId, { attributes: ["instanceId"] }), options)
      ) {
        return;
      }

      // fetch merged permissions (cached internally by PermissionService)
      const userPerms = await PermissionService.getUserServerPermissions(serverId, userId);

      // bypass check if user is instance admin OR has server_admin
      const isInstanceAdmin = instanceRole === "ADMIN";
      const hasServerAdmin = hasServerPermission(userPerms, "server_admin");
      const bypassCheck = isInstanceAdmin || hasServerAdmin;

      if (!bypassCheck) {
        const hasAllPermissions = required.every((perm) => hasServerPermission(userPerms, perm));
        if (!hasAllPermissions) {
          const missingPerms = required.filter((perm) => !hasServerPermission(userPerms, perm));
          console.warn("[ROLE DEBUG] Server Permission Check - DENIED", {
            action: "server_permission_check",
            userName,
            userId,
            serverId,
            requiredPermissions: required,
            missingPermissions: missingPerms,
            calculatePermissions: userPerms.toString(2),
            hasServerAdmin,
            isInstanceAdmin,
            result: "FAIL",
          });
          return sendError(res, "insufficient_permissions", undefined, 403);
        }
      }

      // attach user's effective server permissions to request for downstream use
      req.userServerPermissions = userPerms;
      next();
    } catch (error) {
      return sendError(res, "internal_server_error", undefined, 500);
    }
  };
}

// checks channel-level permissions based on channel membership role or role-based channel permissions
// private channels use ChannelMember.role, public channels use ChannelServerRole settings
export function channelPermissionsRequired(
  required: ChannelPermission[],
  channelIdParam: string = "channelId",
  options: IPermissionRouteOptions = {},
) {
  return async (req, res, next) => {
    try {
      const userId = req.user?.id;
      const userName = req.user?.username || "unknown";
      const instanceRole = req.user?.instanceRole || "USER";

      // get channelId from params, body, or loaded resource (e.g., req.message)
      let channelId = req.params[channelIdParam] || req.body[channelIdParam];
      if (!channelId && req.message?.channelId) {
        channelId = req.message.channelId;
      }

      if (!userId || !channelId) {
        return sendError(res, "unauthorized", undefined, 401);
      }

      // get the channel using service
      const channel = await ChannelService.getById(channelId);
      if (!channel) {
        return sendError(res, "channel_not_found", undefined, 404);
      }
      // checked before the admin bypass: no one here may change another instance's channel
      if (refusedRemoteChange(req, res, channel, options)) return;

      // check if user is instance admin - bypass all channel permission checks
      const isInstanceAdmin = instanceRole === "ADMIN";
      if (isInstanceAdmin) {
        appLogger.info("[ROLE DEBUG] Channel Permission Check - ALLOWED (Instance Admin Bypass)", {
          action: "channel_permission_check",
          userName,
          userId,
          channelId,
          requiredPermissions: required,
          isInstanceAdmin: true,
          bypassReason: "instance_admin",
          result: "PASS",
        });
        // attach dummy permissions (all set) for instance admins
        req.channel = channel;
        req.userChannelPermissions = 0xffffffffffffffffn;
        return next();
      }

      // get effective user permissions for this channel (service handles caching)
      const effectiveUserPermissionMask = await PermissionService.getUserChannelPermissions(channelId, userId);

      if (effectiveUserPermissionMask === 0n) {
        appLogger.warn("[ROLE DEBUG] Channel Permission Check - DENIED (No Channel Access)", {
          action: "channel_permission_check",
          userName,
          userId,
          channelId,
          requiredPermissions: required,
          calculatedPermissions: "0",
          result: "FAIL",
        });
        return sendError(res, "insufficient_permissions", undefined, 403);
      }

      // check all required permissions
      const hasAllPermissions = required.every((perm) => hasChannelPermission(effectiveUserPermissionMask, perm));

      if (!hasAllPermissions) {
        const missingPerms = required.filter((perm) => !hasChannelPermission(effectiveUserPermissionMask, perm));
        appLogger.warn("[ROLE DEBUG] Channel Permission Check - DENIED (Missing Permissions)", {
          action: "channel_permission_check",
          userName,
          userId,
          channelId,
          requiredPermissions: required,
          missingPermissions: missingPerms,
          calculatedPermissions: effectiveUserPermissionMask.toString(2),
          result: "FAIL",
        });
        return sendError(res, "insufficient_permissions", undefined, 403);
      }

      appLogger.info("[ROLE DEBUG] Channel Permission Check - ALLOWED", {
        action: "channel_permission_check",
        userName,
        userId,
        channelId,
        requiredPermissions: required,
        calculatedPermissions: effectiveUserPermissionMask.toString(2),
        result: "PASS",
      });

      // attach user's effective channel permissions and channel to request for downstream use
      req.channel = channel;
      req.userChannelPermissions = effectiveUserPermissionMask;
      next();
    } catch (error) {
      appLogger.error("Error in channelPermissionsRequired middleware:", error);
      return sendError(res, "internal_server_error", undefined, 500);
    }
  };
}

/**
 * optional middleware to calculate and attach user permissions without enforcing them
 * useful for routes where permissions are checked in the controller based on context
 * can also use req.message.channelId if message is already loaded
 */
export function attachUserPermissions(channelIdParam: string = "channelId", serverIdParam: string = "serverId") {
  return async (req, res, next) => {
    try {
      const userId = req.user?.id;
      if (!userId) return next();

      // try to get channel permissions if channelId is present (from param, body, or loaded message)
      let channelId = req.params[channelIdParam] || req.body[channelIdParam];
      if (!channelId && req.message?.channelId) {
        channelId = req.message.channelId;
      }

      if (channelId) {
        const effectiveUserPermissionMask = await PermissionService.getUserChannelPermissions(channelId, userId);
        req.userChannelPermissions = effectiveUserPermissionMask;
      }

      // try to get server permissions if serverId is present
      const serverId = req.params[serverIdParam] || req.body[serverIdParam];
      if (serverId) {
        const mergedPerms = await PermissionService.getUserServerPermissions(serverId, userId);
        req.userServerPermissions = mergedPerms;
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
