import path from "node:path";

import {
  IAdminUsersResponse,
  IAdminUserDetailsResponse,
  IAdminServersResponse,
  IAdminStatsResponse,
  IAdminPendingUsersResponse,
  IAdminUpdateUserRoleResponse,
  IAdminUpdateUserRolesResponse,
  IAdminDeleteUsersResponse,
  ICreateIpBansResponse,
  IInstanceConfigResponse,
  IIpBansResponse,
  IUserIpAddressesResponse,
  IUserInstanceRole,
  IUserProfileUpdatedEvent,
  SocketEventType,
  USER_INSTANCE_ROLES,
  AUTH_PROVIDER_PREFIX,
  CONFIG_KEYS,
  ConfigValueError,
  findConfigKey,
  IConfigValueState,
} from "@refract-chat/sdk";

import UserService from "../services/user";
import AdminUserService from "../services/adminUser";
import ServerService from "../services/server";
import ChannelService from "../services/channel";
import SocketService from "../services/socket";
import IpBanService from "../services/ipBan";
import ProfileService from "../services/profile";
import redisStorage from "../redis/redis";
import FederationEvents from "../federation/events";

import { sendSuccess, sendError } from "../lib/responseHelper";
import { userIdsFromGuids } from "../middleware/userGuid";
import ConfigLibrary from "../lib/config";
import ConfigStore from "../lib/configStore";
import { dataPath } from "../lib/const";
import InstanceKey from "../lib/instanceKey";

/** Every setting as an admin sees it: catalogue keys, then each provider's, never a secret's value. */
function configResponse(): Omit<IInstanceConfigResponse, "success"> {
  const saved = new Map(ConfigStore.entries());
  const keys = CONFIG_KEYS.filter((entry) => !entry.key.includes("*")).map((entry) => entry.key);
  for (const id of ConfigStore.providerIds())
    for (const entry of CONFIG_KEYS)
      if (entry.key.startsWith(`${AUTH_PROVIDER_PREFIX}*.`)) keys.push(entry.key.replace("*", id));
  const values: Record<string, IConfigValueState> = {};
  for (const key of keys) {
    const meta = saved.get(key);
    values[key] = {
      ...(findConfigKey(key)?.secret ? {} : { value: ConfigStore.get(key) }),
      isSet: !!meta,
      ...(ConfigStore.isUnreadable(key) ? { unreadable: true } : {}),
      updatedAt: meta?.updatedAt.toISOString() ?? null,
      updatedBy: meta?.updatedBy ?? null,
    };
  }
  return {
    values,
    uploadCeilingMb: ConfigLibrary.getUploadCeilingMb(),
    storage: {
      dataDir: path.resolve(dataPath()),
      mediaStorage: ConfigLibrary.getMediaConfig().storage,
      instanceKey: InstanceKey.describe(),
      federationKeyPath: path.resolve(ConfigLibrary.getFederationConfig().privateKeyPath),
    },
  };
}

export default class AdminController {
  static getConfig = async (request, response, next) => {
    try {
      response.set("Cache-Control", "no-store");
      return sendSuccess<IInstanceConfigResponse>(response, configResponse());
    } catch (error) {
      next(error);
    }
  };

  static updateConfig = async (request, response, next) => {
    try {
      const values = request.body?.values ?? {};
      const removeProviders = request.body?.removeProviders ?? [];
      if (!values || typeof values !== "object" || Array.isArray(values) || !Array.isArray(removeProviders))
        return sendError(response, "invalid_parameters", "Send values as an object and removeProviders as a list.");
      await ConfigLibrary.update(values, removeProviders, {
        userId: request.user.id,
        role: request.user.instanceRole,
      });
      SocketService.emitInstanceSettingsChanged();
      response.set("Cache-Control", "no-store");
      return sendSuccess<IInstanceConfigResponse>(response, configResponse());
    } catch (error) {
      if (error instanceof ConfigValueError) return sendError(response, "invalid_parameters", error.message);
      next(error);
    }
  };

  // list all users in the instance
  static listUsers = async (request, response, next) => {
    try {
      // when someone was last seen is derived from their addresses, which only admins may see
      const users = await AdminUserService.listUsers(request.user.instanceRole === "ADMIN");
      return sendSuccess<IAdminUsersResponse>(response, { users });
    } catch (error) {
      next(error);
    }
  };

  // the servers an account is in and the bans on it; memberships are personal data, so admins only
  static getUserDetails = async (request, response, next) => {
    try {
      const userId = Number(request.params.userId);
      if (!Number.isSafeInteger(userId) || userId <= 0)
        return sendError(response, "invalid_parameters", "invalid user id");
      return sendSuccess<IAdminUserDetailsResponse>(response, await AdminUserService.getDetails(userId));
    } catch (error) {
      next(error);
    }
  };

  // list all servers in the instance
  static listServers = async (request, response, next) => {
    try {
      const servers = await ServerService.list();
      return sendSuccess<IAdminServersResponse>(response, { servers });
    } catch (error) {
      next(error);
    }
  };

  // get instance statistics (future: populate with actual stats)
  static getStats = async (request, response, next) => {
    try {
      const totalUsers = await UserService.getCount();
      const totalServers = await ServerService.getCount();
      const totalChannels = await ChannelService.getCount();
      const pendingUsers = await UserService.getPendingUsers();

      return sendSuccess<IAdminStatsResponse>(response, {
        stats: {
          totalUsers,
          totalServers,
          totalChannels,
          pendingApprovals: pendingUsers.length,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // get pending approval users (those with instanceRole = "NEW")
  static getPendingUsers = async (request, response, next) => {
    try {
      const users = await UserService.getPendingUsers();
      return sendSuccess<IAdminPendingUsersResponse>(response, { users });
    } catch (error) {
      next(error);
    }
  };

  // update a user's instance role (for approvals)
  static updateUserRole = async (request, response, next) => {
    try {
      const newRole = request.body?.newRole;
      // resolved from the GUID in the path by resolveUserGuid
      const userId = Number(request.params.userId);

      if (!newRole) {
        return sendError(response, "invalid_parameters", "newRole is required");
      }

      if (!USER_INSTANCE_ROLES.includes(newRole)) {
        return sendError(
          response,
          "invalid_parameters",
          `invalid role. allowed values: ${USER_INSTANCE_ROLES.join(", ")}`,
        );
      }

      const [user] = await AdminUserService.updateRoles(request.user.id, [userId], newRole as IUserInstanceRole);

      return sendSuccess<IAdminUpdateUserRoleResponse>(response, { user });
    } catch (error) {
      next(error);
    }
  };

  static updateUserRoles = async (request, response, next) => {
    try {
      const userIds = await userIdsFromGuids(request.body?.userGuids);
      if (!userIds) return sendError(response, "user_not_found", undefined, 404);
      const users = await AdminUserService.updateRoles(request.user.id, userIds, request.body?.newRole);
      return sendSuccess<IAdminUpdateUserRolesResponse>(response, { users });
    } catch (error) {
      next(error);
    }
  };

  static deleteUser = async (request, response, next) => {
    try {
      const deletedUserIds = await AdminUserService.deleteUsers(request.user.id, [Number(request.params.userId)]);
      return sendSuccess<IAdminDeleteUsersResponse>(response, { deletedUserIds });
    } catch (error) {
      next(error);
    }
  };

  static deleteUsers = async (request, response, next) => {
    try {
      const userIds = await userIdsFromGuids(request.body?.userGuids);
      if (!userIds) return sendError(response, "user_not_found", undefined, 404);
      const deletedUserIds = await AdminUserService.deleteUsers(request.user.id, userIds);
      return sendSuccess<IAdminDeleteUsersResponse>(response, { deletedUserIds });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Clear someone's profile customisation, for when it breaks the rules:
   * display name, shape, pronouns, bio, colours, custom CSS and pictures.
   * Moderators cannot reset an admin's profile.
   */
  static resetUserProfile = async (request, response, next) => {
    try {
      const userId = Number.parseInt(request.params.userId, 10);
      if (!Number.isSafeInteger(userId) || userId <= 0) return sendError(response, "invalid_user_id");
      const targetRole = await UserService.getInstanceRole(userId).catch(() => null);
      if (!targetRole) return sendError(response, "user_not_found", undefined, 404);
      if (request.user?.instanceRole !== "ADMIN" && targetRole === "ADMIN") {
        return sendError(response, "insufficient_permissions", "Moderators can't reset an admin's profile.", 403);
      }

      await ProfileService.reset(userId);
      const updated = await UserService.getUserWithStandardFields(userId);
      await redisStorage.userLive.setUserLive(userId, updated);
      await SocketService.emitToUser(userId, SocketEventType.USER_UPDATE, { user: updated });
      const event: IUserProfileUpdatedEvent = { userId, user: UserService.publicFields(updated) };
      await SocketService.emitToUser(userId, SocketEventType.USER_PROFILE_UPDATED, event);
      await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_PROFILE_UPDATED, event);
      // instances holding a copy of them show the reset too
      await FederationEvents.userUpdated(userId);
      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };

  static listIpBans = async (request, response, next) => {
    try {
      return sendSuccess<IIpBansResponse>(response, { bans: await IpBanService.list() });
    } catch (error) {
      next(error);
    }
  };

  // ban one address or range, or every address a user has connected from
  static createIpBan = async (request, response, next) => {
    try {
      const { address, userGuid, reason } = request.body ?? {};
      if (reason !== undefined && reason !== null && (typeof reason !== "string" || reason.length > 512)) {
        return sendError(response, "invalid_parameters", "Keep the reason under 513 characters.");
      }

      const shared = { reason, createdBy: request.user!.id, requesterIp: request.clientIp };
      let result: { bans: ICreateIpBansResponse["bans"]; skipped: ICreateIpBansResponse["skipped"] };

      if (userGuid !== undefined) {
        if (address !== undefined) {
          return sendError(response, "invalid_parameters", "Provide either an address or a userGuid.");
        }
        const [userId] = (await userIdsFromGuids([userGuid])) ?? [];
        if (userId === undefined) return sendError(response, "user_not_found", undefined, 404);
        result = await IpBanService.banUser({ ...shared, userId });
      } else {
        result = { bans: [await IpBanService.create({ ...shared, address })], skipped: [] };
      }

      await AdminController.disconnectBannedSockets(request);
      return sendSuccess<ICreateIpBansResponse>(response, result);
    } catch (error) {
      next(error);
    }
  };

  static deleteIpBan = async (request, response, next) => {
    try {
      const banId = Number(request.params.banId);
      if (!Number.isSafeInteger(banId) || banId <= 0)
        return sendError(response, "invalid_parameters", "invalid ban id");
      if (!(await IpBanService.remove(banId)))
        return sendError(response, "not_found", "That IP ban no longer exists.", 404);
      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };

  static getUserIpAddresses = async (request, response, next) => {
    try {
      const userId = Number(request.params.userId);
      if (!Number.isSafeInteger(userId) || userId <= 0)
        return sendError(response, "invalid_parameters", "invalid user id");
      return sendSuccess<IUserIpAddressesResponse>(response, {
        addresses: await IpBanService.listUserAddresses(userId),
      });
    } catch (error) {
      next(error);
    }
  };

  // live connections from a newly banned address end now rather than at their next request
  private static async disconnectBannedSockets(request) {
    const io = request.app?.locals?.io;
    if (!io) return;
    for (const socket of await io.fetchSockets()) {
      if (await IpBanService.isBanned(socket.data.clientIp)) socket.disconnect(true);
    }
  }
}
