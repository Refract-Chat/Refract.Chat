import { Op } from "sequelize";
import { ChannelType, SocketEventType, guidInstance } from "@refract-chat/sdk";

import database from "../../models";

import SocketService from "../services/socket";
import FederationChannels from "../federation/channels";
import FederationClient from "../federation/client";
import FederationMaintenance from "../federation/maintenance";
import { refreshMemberPresence } from "../federation/presenceRefresh";

import ChannelService from "../services/channel";
import AccessAnnounceService from "../services/accessAnnounce";
import CategoryService from "../services/category";
import UserService from "../services/user";
import ServerMemberService from "../services/serverMember";
import ChannelMemberService from "../services/channelMember";
import ChannelReadService from "../services/channelRead";
import PermissionService from "../services/permission";
import ServerRoleService from "../services/serverRole";
import CategoryPermissionService from "../services/categoryPermission";
import AuditLogService from "../services/auditLog";
import {
  MAX_GROUP_CONVERSATION_MEMBERS,
  MAX_SLOW_MODE_SECONDS,
  MAX_VOICE_USER_LIMIT,
  hasChannelPermission,
  serializePermissions,
} from "@refract-chat/sdk";
import { appLogger } from "../middleware/logging";

import { sendSuccess, sendError } from "../lib/responseHelper";
import { userIdsFromGuids } from "../middleware/userGuid";
import {
  IPrivateChannelsResponse,
  ICreateChannelResponse,
  IServerChannelsResponse,
  IChannelMembersResponse,
  ILeaveServerResponse,
  IPrivateChannelVisibilityResponse,
  type ChannelPrivateVisibilityChangedEvent,
} from "@refract-chat/sdk";

type AccessChange = { isPrivate?: boolean; accessRoleIds?: number[] };

const { User } = database;

/** members whose channel access is worked out at once when listing who can view a channel */
const MEMBER_PERMISSION_BATCH = 20;

export default class ChannelController {
  /**
   * Read `isPrivate` / `accessRoleIds` from a request and check the caller
   * may set them.
   *
   * Who can see a channel is a grant of access, so it needs `update_roles` as
   * well as the channel permission the route checked. Roles above the caller's
   * own cannot be added to or taken off the list; their own role can.
   * Categories use it too, for the channels that follow them.
   */
  static async readAccessChange(
    request,
    serverId: number,
    currentRoleIds: number[] = [],
  ): Promise<{ change: AccessChange } | { error: { code: any; message?: string; status: number } }> {
    const change: AccessChange = {};
    const { isPrivate, accessRoleIds } = request.body ?? {};

    if (isPrivate !== undefined) {
      if (typeof isPrivate !== "boolean") {
        return { error: { code: "invalid_parameters", message: "isPrivate must be true or false", status: 400 } };
      }
      change.isPrivate = isPrivate;
    }

    if (accessRoleIds !== undefined) {
      if (!Array.isArray(accessRoleIds) || !accessRoleIds.every(Number.isInteger)) {
        return {
          error: { code: "invalid_parameters", message: "accessRoleIds must be an array of role ids", status: 400 },
        };
      }
      change.accessRoleIds = Array.from(new Set<number>(accessRoleIds));
    }

    if (change.isPrivate === undefined && change.accessRoleIds === undefined) return { change };

    const userId = request.user!.id;
    const instanceAdmin = request.user?.instanceRole === "ADMIN";
    if (!instanceAdmin && !(await PermissionService.checkUserHasServerPermission(serverId, userId, "update_roles"))) {
      return {
        error: {
          code: "insufficient_permissions",
          message: "choosing who can see a channel needs the Edit roles permission",
          status: 403,
        },
      };
    }

    if (change.accessRoleIds) {
      const roles = await ServerRoleService.list(serverId);
      const rolesById = new Map<number, any>(roles.map((role) => [role.id, role]));
      if (change.accessRoleIds.some((roleId) => !rolesById.has(roleId))) {
        return { error: { code: "role_not_found", status: 404 } };
      }

      const authority = await ServerRoleService.getAuthority(serverId, userId, instanceAdmin);
      const current = new Set(currentRoleIds);
      const wanted = new Set(change.accessRoleIds);
      const changed = [
        ...change.accessRoleIds.filter((roleId) => !current.has(roleId)),
        ...currentRoleIds.filter((roleId) => !wanted.has(roleId)),
      ];
      for (const roleId of changed) {
        const role = rolesById.get(roleId);
        if (!role) continue;
        if (!authority.canManageEveryRole && role.position < authority.highestPosition) {
          return {
            error: {
              code: "insufficient_permissions",
              message: "you cannot change channel access for roles above your own",
              status: 403,
            },
          };
        }
      }
    }

    return { change };
  }

  /** a channel the caller cannot see is treated as one that does not exist */
  private static async canSeeChannel(request, channelId: number): Promise<boolean> {
    if (request.user?.instanceRole === "ADMIN") return true;
    return PermissionService.checkUserHasAllChannelPermissions(channelId, request.user!.id, "view_channel");
  }

  // get all private channels for current user
  static listPrivateChannels = async (request, response, next) => {
    try {
      const userId = request.user!.id;

      const channels = await ChannelService.listPrivateChannelsForUser(userId);
      // copies of conversations other instances own catch up in the background if it has been a while
      FederationMaintenance.refreshStale(
        "channel",
        channels.filter((channel: any) => channel.instance).map((channel: any) => channel.id),
      );
      return sendSuccess<IPrivateChannelsResponse>(response, { channels });
    } catch (error) {
      next(error);
    }
  };

  // create or get private channel with one or more users
  /**
   * Why the caller may not bring these people into a conversation, or null: each
   * must let them message ("Who can message me"). Someone elsewhere is asked by
   * their own instance, which answers with its reason.
   */
  private static async targetsRefusal(caller: { id: number; guid: string }, targetIds: number[]) {
    for (const targetId of targetIds) {
      const refusal = await UserService.messagingRefusal(caller.id, targetId);
      if (refusal) return refusal;
    }
    const remote = await User.findAll({
      where: { id: targetIds, instanceId: { [Op.ne]: null } },
      attributes: ["guid"],
    });
    for (const target of remote)
      await FederationClient.assertDeliverable(guidInstance(target.guid)!, target.guid, caller.guid, "message");
    return null;
  }

  static createPrivateChannel = async (request, response, next) => {
    try {
      const userId = request.user!.id;

      const guids = request.body?.userGuids;
      if (!Array.isArray(guids)) return sendError(response, "invalid_user_id");
      // too many to be a group is said before anyone is looked up
      if (new Set(guids).size + 1 > MAX_GROUP_CONVERSATION_MEMBERS) return sendError(response, "group_too_large");
      const targets = await userIdsFromGuids(guids);
      if (!targets) return sendError(response, "user_not_found", undefined, 404);
      if (targets.includes(userId)) {
        return sendError(response, "cannot_create_private_channel_with_yourself");
      }

      const targetUserIds = [...new Set(targets)];
      if (targetUserIds.length === 0) {
        return sendError(response, "invalid_user_id");
      }
      if (targetUserIds.length + 1 > MAX_GROUP_CONVERSATION_MEMBERS) {
        return sendError(response, "group_too_large");
      }

      const refusal = await ChannelController.targetsRefusal(request.user!, targetUserIds);
      if (refusal) return sendError(response, refusal, undefined, 403);

      const allUserIds = [userId, ...targetUserIds];

      const channel = await ChannelService.createPrivateChannel(allUserIds);

      // emit private channel created event
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_PRIVATE_CREATED, {
        channel,
      });

      return sendSuccess<ICreateChannelResponse>(response, { channel });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Bring friends into a private channel the caller is in. They join the
   * conversation as it is, history and all: one without the history is a new
   * group, which createPrivateChannel makes. Everyone in it, the newcomers
   * included, is sent the conversation with its new member list.
   */
  static addPrivateChannelMembers = async (request, response, next) => {
    try {
      const actingUserId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      if (isNaN(channelId)) {
        return sendError(response, "invalid_channel_id");
      }

      const guids = request.body?.userGuids;
      if (!Array.isArray(guids) || guids.length === 0) return sendError(response, "invalid_user_id");
      const userIds = await userIdsFromGuids(guids);
      if (!userIds) return sendError(response, "user_not_found", undefined, 404);

      const channel = await ChannelService.getById(channelId);
      if (!channel || channel.type !== ChannelType.PRIVATE) {
        return sendError(response, "channel_not_found", undefined, 404);
      }
      if (!(await ChannelMemberService.checkMembership(channelId, actingUserId))) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const memberIds = new Set(await ChannelMemberService.getUserIdsByChannelId(channelId));
      const newcomers = [...new Set<number>(userIds)].filter((id) => !memberIds.has(id));
      if (newcomers.length === 0) {
        return sendError(response, "already_member", "Everyone you chose is already in this conversation.");
      }
      if (memberIds.size + newcomers.length > MAX_GROUP_CONVERSATION_MEMBERS) {
        return sendError(response, "group_too_large");
      }

      // as when starting one: only people who let you message them
      const refusal = await ChannelController.targetsRefusal(request.user!, newcomers);
      if (refusal) return sendError(response, refusal, undefined, 403);

      // a conversation another instance owns gains them there; we vouch for the check
      if (channel.instanceId) {
        const updated = await FederationChannels.addMembersRemote(actingUserId, channel, newcomers);
        return sendSuccess<ICreateChannelResponse>(response, { channel: updated });
      }

      for (const targetUserId of newcomers) {
        await ChannelMemberService.addMember(channelId, targetUserId, "MEMBER", actingUserId);
      }

      const updated = await ChannelService.getPrivateChannel(channelId);
      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_PRIVATE_CREATED, { channel: updated });

      return sendSuccess<ICreateChannelResponse>(response, { channel: updated });
    } catch (error) {
      next(error);
    }
  };

  // Any current member can change the shared conversation name.
  static renamePrivateChannel = async (request, response, next) => {
    try {
      const channelId = Number(request.params.channelId);
      if (!Number.isSafeInteger(channelId) || channelId <= 0) return sendError(response, "invalid_channel_id");
      const channel = await ChannelService.getById(channelId);
      if (
        !channel ||
        channel.type !== ChannelType.PRIVATE ||
        channel.serverId ||
        !(await ChannelMemberService.checkMembership(channelId, request.user!.id))
      ) {
        return sendError(response, "channel_not_found", undefined, 404);
      }
      if (channel.instanceId) return sendError(response, "remote_object_readonly", undefined, 409);
      const { name } = request.body ?? {};
      if (typeof name !== "string" || name.trim().length > 128) {
        return sendError(response, "invalid_parameters", "Name must be a string of at most 128 characters.", 400);
      }
      await ChannelService.update(channelId, { name: name.trim() || null });
      const updated = await ChannelService.getPrivateChannel(channelId);
      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_PRIVATE_CREATED, { channel: updated });
      return sendSuccess<ICreateChannelResponse>(response, { channel: updated });
    } catch (error) {
      next(error);
    }
  };

  // get channels for a server (user must be a member)
  static listServerChannels = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const serverId = parseInt(request.params.serverId);

      const [channels, categories, occupied] = await Promise.all([
        ChannelService.listByServerForUser(serverId, userId),
        CategoryService.getByServerId(serverId),
        ChannelService.getOccupiedCategoryIds(serverId),
      ]);

      return sendSuccess<IServerChannelsResponse>(response, {
        channels,
        categories: ChannelService.categoriesShownWith(categories, occupied, channels),
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Move and reorder a server's channels and categories in one go - what a
   * drag in the sidebar does. Answers with the channels and categories as the
   * caller now sees them.
   */
  static updateLayout = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const serverId = parseInt(request.params.serverId);

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      const { channels = [], categories = [] } = request.body ?? {};
      const isPosition = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;
      const channelsValid =
        Array.isArray(channels) &&
        channels.every(
          (placement) =>
            Number.isInteger(placement?.id) &&
            isPosition(placement.position) &&
            (placement.categoryId === null || Number.isInteger(placement.categoryId)),
        );
      const categoriesValid =
        Array.isArray(categories) &&
        categories.every((placement) => Number.isInteger(placement?.id) && isPosition(placement.position));
      if (!channelsValid || !categoriesValid) {
        return sendError(
          response,
          "invalid_parameters",
          "each channel needs an id, a categoryId or null, and a position; each category an id and a position",
        );
      }

      const problem = await ChannelService.applyLayout(
        serverId,
        userId,
        request.user?.instanceRole === "ADMIN",
        channels,
        categories,
      );
      if (problem) {
        return sendError(response, problem.code, problem.message, 404);
      }

      await ChannelService.emitServerChannelsUpdated(serverId);

      const [visible, serverCategories, occupied] = await Promise.all([
        ChannelService.listByServerForUser(serverId, userId),
        CategoryService.getByServerId(serverId),
        ChannelService.getOccupiedCategoryIds(serverId),
      ]);
      return sendSuccess<IServerChannelsResponse>(response, {
        channels: visible,
        categories: ChannelService.categoriesShownWith(serverCategories, occupied, visible),
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Create a channel in a server. Created in a category without an access list
   * of its own, it follows the category's permissions from the start.
   */
  static createServerChannel = async (request, response, next) => {
    appLogger.debug("Received request to create server channel", { body: request.body });
    try {
      const userId = request.user!.id;

      const { name, type, categoryId } = request.body;
      if (request.body.isNsfw !== undefined && typeof request.body.isNsfw !== "boolean") {
        return sendError(response, "invalid_parameters", "isNsfw must be true or false");
      }
      const serverId = request.params.serverId ?? request.body.serverId;

      if (typeof name !== "string" || name.trim().length === 0) {
        return sendError(response, "name_required");
      }

      const serverIdNum = parseInt(serverId);
      if (isNaN(serverIdNum)) {
        return sendError(response, "invalid_server_id");
      }

      const categoryIdNum = categoryId ? Number(categoryId) : undefined;
      if (categoryIdNum !== undefined) {
        if (!Number.isInteger(categoryIdNum)) return sendError(response, "invalid_category_id");
        if (!(await CategoryService.verifyCategoryBelongsToServer(categoryIdNum, serverIdNum))) {
          return sendError(response, "category_not_found", undefined, 404);
        }
      }

      appLogger.debug("Creating channel with data", { serverId, name, type, categoryId });

      const access = await ChannelController.readAccessChange(request, serverIdNum);
      if ("error" in access) {
        return sendError(response, access.error.code, access.error.message, access.error.status);
      }
      const followsCategory =
        categoryIdNum !== undefined &&
        access.change.isPrivate === undefined &&
        access.change.accessRoleIds === undefined;

      const channel = await ChannelService.create({
        serverId: serverIdNum,
        name: name.trim(),
        type: type || ChannelType.SERVER_TEXT,
        categoryId: categoryIdNum,
        createdBy: userId,
        isPrivate: access.change.isPrivate,
        accessRoleIds: access.change.accessRoleIds,
        isNsfw: request.body.isNsfw,
      });
      if (followsCategory) {
        await CategoryPermissionService.syncChannels(serverIdNum, categoryIdNum!, [channel.id]);
      }

      appLogger.debug("Created channel", { channel });

      // each member hears about it only if they can see it
      await ChannelService.emitServerChannelsUpdated(serverIdNum, channel.id);
      await AuditLogService.record(
        serverIdNum,
        userId,
        "channel_create",
        { type: "channel", id: channel.id, name: channel.name },
        { type: channel.type, ...(access.change.isPrivate ? { isPrivate: true } : {}) },
      );

      const created = (await ChannelService.listByServerForUser(serverIdNum, userId)).find(
        (visible) => visible.id === channel.id,
      );
      return sendSuccess<ICreateChannelResponse>(response, { channel: created ?? channel });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Update a server channel: its details, who can see it, slow mode or user
   * limit, or putting it back in step with its category.
   *
   * A channel given its own access list, or moved to another category, stops
   * following its category and keeps what it has.
   */
  static updateServerChannel = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const channelId = parseInt(request.params.channelId);

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      if (isNaN(channelId)) {
        return sendError(response, "invalid_channel_id");
      }

      const existingChannel = await ChannelService.getById(channelId);
      if (
        !existingChannel ||
        existingChannel.serverId !== serverId ||
        !(await ChannelController.canSeeChannel(request, channelId))
      ) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const currentAccess = (await ChannelService.getAccessRoleIds([channelId])).get(channelId) ?? [];
      const access = await ChannelController.readAccessChange(request, serverId, currentAccess);
      if ("error" in access) {
        return sendError(response, access.error.code, access.error.message, access.error.status);
      }

      const updates: Record<string, any> = {};

      if (request.body.isNsfw !== undefined) {
        if (typeof request.body.isNsfw !== "boolean") {
          return sendError(response, "invalid_parameters", "isNsfw must be true or false");
        }
        updates.isNsfw = request.body.isNsfw;
      }

      if (access.change.isPrivate !== undefined) {
        updates.isPrivate = access.change.isPrivate;
      }

      if (request.body.name !== undefined) {
        if (typeof request.body.name !== "string" || request.body.name.trim().length === 0) {
          return sendError(response, "name_required");
        }

        updates.name = request.body.name.trim();
      }

      if (request.body.description !== undefined) {
        updates.description =
          request.body.description === null || request.body.description === ""
            ? null
            : String(request.body.description).trim();
      }

      if (request.body.position !== undefined) {
        const parsedPosition = Number(request.body.position);
        if (!Number.isInteger(parsedPosition) || parsedPosition < 0) {
          return sendError(response, "invalid_parameters");
        }

        updates.position = parsedPosition;
      }

      if (request.body.categoryId !== undefined) {
        if (request.body.categoryId === null || request.body.categoryId === "") {
          updates.categoryId = null;
        } else {
          const parsedCategoryId = Number(request.body.categoryId);
          if (!Number.isInteger(parsedCategoryId)) {
            return sendError(response, "invalid_category_id");
          }

          const belongs = await CategoryService.verifyCategoryBelongsToServer(parsedCategoryId, serverId);
          if (!belongs) {
            return sendError(response, "category_not_found", undefined, 404);
          }

          updates.categoryId = parsedCategoryId;
        }
      }

      const { slowModeSeconds, userLimit, syncWithCategory } = request.body;
      if (slowModeSeconds !== undefined) {
        if (existingChannel.type !== ChannelType.SERVER_TEXT) {
          return sendError(response, "invalid_parameters", "only text channels have slow mode");
        }
        if (!Number.isSafeInteger(slowModeSeconds) || slowModeSeconds < 0 || slowModeSeconds > MAX_SLOW_MODE_SECONDS) {
          return sendError(response, "invalid_parameters", `slow mode is from 0 to ${MAX_SLOW_MODE_SECONDS} seconds`);
        }
        updates.slowModeSeconds = slowModeSeconds;
      }
      if (userLimit !== undefined) {
        if (existingChannel.type !== ChannelType.SERVER_VOICE) {
          return sendError(response, "invalid_parameters", "only voice channels have a user limit");
        }
        if (!Number.isSafeInteger(userLimit) || userLimit < 0 || userLimit > MAX_VOICE_USER_LIMIT) {
          return sendError(response, "invalid_parameters", `a user limit is from 0 to ${MAX_VOICE_USER_LIMIT}`);
        }
        updates.userLimit = userLimit;
      }

      const changesAccess = access.change.isPrivate !== undefined || access.change.accessRoleIds !== undefined;
      if (syncWithCategory !== undefined && syncWithCategory !== true) {
        return sendError(response, "invalid_parameters", "syncWithCategory can only be true");
      }
      const targetCategoryId = updates.categoryId !== undefined ? updates.categoryId : existingChannel.categoryId;
      if (syncWithCategory) {
        if (changesAccess) {
          return sendError(
            response,
            "invalid_parameters",
            "choose the category's access or the channel's own, not both",
          );
        }
        if (!targetCategoryId) {
          return sendError(response, "invalid_parameters", "the channel is not in a category");
        }
        // copying the category's access list onto the channel is a grant of access
        const instanceAdmin = request.user?.instanceRole === "ADMIN";
        if (
          !instanceAdmin &&
          !(await PermissionService.checkUserHasServerPermission(serverId, request.user!.id, "update_roles"))
        ) {
          return sendError(
            response,
            "insufficient_permissions",
            "syncing a channel's permissions needs the Edit roles permission",
            403,
          );
        }
      }

      const movesCategory = updates.categoryId !== undefined && updates.categoryId !== existingChannel.categoryId;
      if (!syncWithCategory && (changesAccess || movesCategory)) updates.syncedWithCategory = false;

      const reshapesAccess = changesAccess || !!syncWithCategory;

      // opening the channel up, or adding a role to its list, lets people in
      // who have none of its history to catch up on
      const updatedChannel = await ChannelReadService.applyAccessChange(
        serverId,
        reshapesAccess ? null : [],
        async () => {
          const updated = await ChannelService.update(channelId, updates);
          if (!updated) return null;

          if (access.change.accessRoleIds) {
            await ChannelService.setAccessRoles(serverId, channelId, access.change.accessRoleIds);
          } else if (access.change.isPrivate !== undefined) {
            await PermissionService.invalidateChannelPermissions(serverId, channelId);
          }
          if (syncWithCategory) {
            await CategoryPermissionService.syncChannels(serverId, targetCategoryId, [channelId]);
          }
          return updated;
        },
      );
      if (!updatedChannel) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const channel = await ChannelService.getById(channelId);
      if (!channel) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      await ChannelService.emitServerChannelsUpdated(serverId);
      // members who lost the channel, or gained it, may have lost or gained the whole server
      if (reshapesAccess) await AccessAnnounceService.accessChanged(serverId, null);

      const details: Record<string, unknown> = {};
      if (updates.name !== undefined && updates.name !== existingChannel.name) {
        details.name = { from: existingChannel.name, to: updates.name };
      }
      if (updates.description !== undefined && updates.description !== existingChannel.description) {
        details.topic = true;
      }
      if (movesCategory) details.categoryId = { from: existingChannel.categoryId, to: updates.categoryId };
      for (const key of ["isPrivate", "isNsfw", "slowModeSeconds", "userLimit"] as const) {
        if (updates[key] !== undefined && updates[key] !== existingChannel[key]) {
          details[key] = { from: existingChannel[key], to: updates[key] };
        }
      }
      if (access.change.accessRoleIds) details.accessRoleIds = access.change.accessRoleIds;
      if (syncWithCategory) details.syncedWithCategory = true;
      if (Object.keys(details).length > 0) {
        await AuditLogService.record(
          serverId,
          request.user!.id,
          "channel_update",
          { type: "channel", id: channelId, name: channel.name },
          details,
        );
      }

      const visible = (await ChannelService.listByServerForUser(serverId, request.user!.id)).find(
        (candidate) => candidate.id === channelId,
      );
      return sendSuccess<ICreateChannelResponse>(response, { channel: visible ?? channel });
    } catch (error) {
      next(error);
    }
  };

  /**
   * A copy of a channel just below it: type, category, topic, limits and
   * permissions, none of what was said in it. Copying permissions hands out the
   * same access again, so a channel with any needs the Edit roles permission.
   */
  static duplicateServerChannel = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const serverId = parseInt(request.params.serverId);
      const channelId = parseInt(request.params.channelId);
      if (isNaN(serverId)) return sendError(response, "invalid_server_id");
      if (isNaN(channelId)) return sendError(response, "invalid_channel_id");

      const source = await ChannelService.getById(channelId);
      if (!source || source.serverId !== serverId || !(await ChannelController.canSeeChannel(request, channelId))) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const { name } = request.body ?? {};
      if (name !== undefined && (typeof name !== "string" || name.trim().length === 0)) {
        return sendError(response, "name_required");
      }

      const instanceAdmin = request.user?.instanceRole === "ADMIN";
      const rows = (await ChannelService.getAccessRoleIds([channelId])).get(channelId) ?? [];
      if (
        rows.length > 0 &&
        !instanceAdmin &&
        !(await PermissionService.checkUserHasServerPermission(serverId, userId, "update_roles"))
      ) {
        return sendError(
          response,
          "insufficient_permissions",
          "copying a channel's permissions needs the Edit roles permission",
          403,
        );
      }

      const channel = await ChannelService.duplicate(channelId, userId, name?.trim());

      await ChannelService.emitServerChannelsUpdated(serverId, channel.id);
      await AuditLogService.record(
        serverId,
        userId,
        "channel_create",
        { type: "channel", id: channel.id, name: channel.name },
        { type: channel.type, duplicatedFrom: { id: source.id, name: source.name } },
      );

      const created = (await ChannelService.listByServerForUser(serverId, userId)).find(
        (visible) => visible.id === channel.id,
      );
      return sendSuccess<ICreateChannelResponse>(response, { channel: created ?? channel.toJSON() });
    } catch (error) {
      next(error);
    }
  };

  // delete an existing server channel
  static deleteServerChannel = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const channelId = parseInt(request.params.channelId);

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      if (isNaN(channelId)) {
        return sendError(response, "invalid_channel_id");
      }

      const existingChannel = await ChannelService.getById(channelId);
      if (
        !existingChannel ||
        existingChannel.serverId !== serverId ||
        !(await ChannelController.canSeeChannel(request, channelId))
      ) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const deleted = await ChannelService.delete(channelId);
      if (!deleted) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      await PermissionService.invalidateChannelPermissions(serverId, channelId);
      await ChannelService.emitServerChannelsUpdated(serverId);
      await AuditLogService.record(
        serverId,
        request.user!.id,
        "channel_delete",
        { type: "channel", id: channelId, name: existingChannel.name },
        { type: existingChannel.type },
      );

      return sendSuccess<ILeaveServerResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // remove a member from a private channel
  static removePrivateChannelMember = async (request, response, next) => {
    try {
      const actingUserId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      const targetUserId = parseInt(request.params.userId);
      const { deleteIfLast = false } = request.body ?? {};
      if (typeof deleteIfLast !== "boolean" || (deleteIfLast && actingUserId !== targetUserId))
        return sendError(
          response,
          "invalid_parameters",
          "Only your own departure can confirm deleting a final-member conversation.",
        );

      if (isNaN(channelId)) {
        return sendError(response, "invalid_channel_id");
      }

      if (isNaN(targetUserId)) {
        return sendError(response, "invalid_user_id");
      }

      const channel = await ChannelService.getById(channelId);
      if (!channel || channel.type !== ChannelType.PRIVATE) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const actingMembership = await ChannelMemberService.checkMembership(channelId, actingUserId);
      if (!actingMembership) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }

      const targetMembership = await ChannelMemberService.checkMembership(channelId, targetUserId);
      if (!targetMembership) {
        return sendError(response, "not_a_member", undefined, 404);
      }

      if (actingUserId !== targetUserId && actingMembership.role !== "ADMIN") {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }

      // in a conversation another instance owns, we can only take ourselves out, and only there
      if (channel.instanceId) {
        if (actingUserId !== targetUserId) return sendError(response, "remote_object_readonly", undefined, 409);
        await FederationChannels.leaveRemote(actingUserId, channel, deleteIfLast);
        return sendSuccess<ILeaveServerResponse>(response, {});
      }

      await ChannelService.removePrivateMember(channelId, actingUserId, targetUserId, deleteIfLast);

      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MEMBER_LEFT, {
        channelId,
        userId: targetUserId,
      });

      await SocketService.emitToUser(targetUserId, SocketEventType.CHANNEL_MEMBER_LEFT, {
        channelId,
        userId: targetUserId,
      });

      return sendSuccess<ILeaveServerResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  /**
   * Take a direct message out of your own list - and its badge - or put it
   * back. Only your own devices are told: the others in it never learn that
   * you hid it, and their next message brings it back.
   */
  static hidePrivateChannel = (request, response, next) =>
    ChannelController.setPrivateChannelHidden(request, response, next, true);

  static showPrivateChannel = (request, response, next) =>
    ChannelController.setPrivateChannelHidden(request, response, next, false);

  /**
   * Delete a private channel for yourself. Everything said in it so far stops
   * being yours to read, reply to, react to or be notified about; it leaves
   * your list, read, until the next message. The others keep all of it, and
   * are not told. Your other devices are, so they drop it too.
   */
  static deletePrivateChannelHistory = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      if (isNaN(channelId)) {
        return sendError(response, "invalid_channel_id");
      }

      const channel = await ChannelService.getById(channelId);
      if (!channel || channel.type !== ChannelType.PRIVATE || channel.serverId) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      // someone outside the conversation is told no more than that it does not exist
      const result = await ChannelMemberService.clearHistory(channelId, userId);
      if (!result) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const visibility = ChannelMemberService.visibilityOf(result.member);
      await SocketService.emitToUser(userId, SocketEventType.CHANNEL_PRIVATE_VISIBILITY_CHANGED, {
        channelId,
        ...visibility,
      } satisfies ChannelPrivateVisibilityChangedEvent);
      if (result.channelRead) {
        await SocketService.emitToUser(userId, SocketEventType.CHANNEL_READ_STATE_UPDATED, {
          channelId,
          userId,
          unreadCount: 0,
          mentionCount: 0,
          lastReadAt: result.channelRead.lastReadAt,
        });
      }

      return sendSuccess<IPrivateChannelVisibilityResponse>(response, visibility);
    } catch (error) {
      next(error);
    }
  };

  private static async setPrivateChannelHidden(request, response, next, hidden: boolean) {
    try {
      const userId = request.user!.id;
      const channelId = parseInt(request.params.channelId);
      if (isNaN(channelId)) {
        return sendError(response, "invalid_channel_id");
      }

      const channel = await ChannelService.getById(channelId);
      if (!channel || channel.type !== ChannelType.PRIVATE || channel.serverId) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      // someone outside the conversation is told no more than that it does not exist
      const result = await ChannelMemberService.setHidden(channelId, userId, hidden);
      if (!result) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const visibility = ChannelMemberService.visibilityOf(result.member);
      await SocketService.emitToUser(userId, SocketEventType.CHANNEL_PRIVATE_VISIBILITY_CHANGED, {
        channelId,
        ...visibility,
      } satisfies ChannelPrivateVisibilityChangedEvent);
      // hiding read it, so the user's other devices clear its badge too
      if (result.channelRead) {
        await SocketService.emitToUser(userId, SocketEventType.CHANNEL_READ_STATE_UPDATED, {
          channelId,
          userId,
          unreadCount: 0,
          mentionCount: 0,
          lastReadAt: result.channelRead.lastReadAt,
        });
      }

      return sendSuccess<IPrivateChannelVisibilityResponse>(response, visibility);
    } catch (error) {
      next(error);
    }
  }

  // get members with access to a channel (includes role/nickname info)
  static getChannelMembers = async (request, response, next) => {
    try {
      const channelId = parseInt(request.params.channelId);

      const channel = await ChannelService.getById(channelId);
      if (!channel) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      // gather raw member objects depending on channel type
      let rawMembers: any[] = [];
      if (channel.serverId) {
        rawMembers = await ServerMemberService.getUsersByServerId(channel.serverId);
      } else {
        rawMembers = await ChannelMemberService.getUsersByChannelId(channelId);
      }

      // build response structures
      const members: any[] = [];
      const permissionsData: Record<number, any> = {};

      // each member is checked exactly as before, a batch at a time rather than
      // one after another: a large server's list waited on every check in turn
      const memberPermissions: bigint[] = [];
      for (let start = 0; start < rawMembers.length; start += MEMBER_PERMISSION_BATCH) {
        const batch = rawMembers.slice(start, start + MEMBER_PERMISSION_BATCH);
        memberPermissions.push(
          ...(await Promise.all(
            batch.map((member) => PermissionService.getUserChannelPermissions(channelId, member.userId)),
          )),
        );
      }

      for (const [index, member] of rawMembers.entries()) {
        const perms = memberPermissions[index];

        // only include users that can view the channel
        if (!hasChannelPermission(perms, "view_channel")) {
          continue;
        }

        if (member.user) {
          members.push(member.user);
        }
        permissionsData[member.userId] = {
          userId: member.userId,
          serverId: channel.serverId || null,
          channelId,
          channelPermissionMask: serializePermissions(perms),
          roleIds: (member.roles || []).map((r: any) => r.role?.id).filter((x: any) => !!x),
        };
      }

      refreshMemberPresence(
        request.user!.id,
        members.map((member) => member.id),
      );

      // fetch roles for the server if applicable; this lets the client
      // recreate role-based logic without an extra roundtrip
      let roles = [];
      if (channel.serverId) {
        roles = await ServerRoleService.list(channel.serverId);
      }

      return sendSuccess<IChannelMembersResponse>(response, {
        members,
        permissions: { byMemberId: permissionsData },
        roles,
      });
    } catch (error) {
      next(error);
    }
  };
}
