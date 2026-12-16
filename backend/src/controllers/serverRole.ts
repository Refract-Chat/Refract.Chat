import { appLogger } from "../middleware/logging";

import PermissionService from "../services/permission";
import ServerRoleService, { RoleRuleError } from "../services/serverRole";
import ServerMemberService from "../services/serverMember";
import ChannelRoleService from "../services/channelRole";
import ChannelService from "../services/channel";
import ChannelReadService from "../services/channelRead";
import CategoryService from "../services/category";
import CategoryPermissionService from "../services/categoryPermission";
import AuditLogService from "../services/auditLog";
import AccessAnnounceService from "../services/accessAnnounce";

import { sendSuccess, sendError } from "../lib/responseHelper";
import { userIdsFromGuids } from "../middleware/userGuid";
import {
  IListServerRolesResponse,
  IGetServerRoleResponse,
  ICreateServerRoleResponse,
  IUpdateServerRoleResponse,
  IDeleteServerRoleResponse,
  IAssignRoleResponse,
  IRemoveRoleResponse,
  IGetMemberRolesResponse,
  IUpdateRolePositionsResponse,
  IRoleMembersResponse,
  ISetRoleMembersResponse,
  ISetMemberRolesResponse,
  IChannelRoleOverridesResponse,
  parsePermissionMask,
} from "@refract-chat/sdk";

const isInstanceAdmin = (request) => request.user?.instanceRole === "ADMIN";

/** a channel the caller cannot see is treated as one that does not exist */
const canSeeChannel = async (request, channelId: number) =>
  isInstanceAdmin(request) ||
  PermissionService.checkUserHasAllChannelPermissions(channelId, request.user.id, "view_channel");

const sendRuleError = (response, problem: RoleRuleError) =>
  sendError(response, problem.code, problem.message, problem.status);

export default class ServerRoleController {
  /**
   * list all roles in a server
   */
  static listRoles = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      const roles = await ServerRoleService.list(serverId);
      return sendSuccess<IListServerRolesResponse>(response, { roles });
    } catch (error) {
      next(error);
    }
  };

  /**
   * get a single role
   */
  static getRole = async (request, response, next) => {
    try {
      const roleId = parseInt(request.params.roleId);
      const serverId = parseInt(request.params.serverId);

      if (isNaN(roleId)) {
        return sendError(response, "invalid_role_id");
      }

      const role = await ServerRoleService.getById(roleId);
      if (!role || role.serverId !== serverId) {
        return sendError(response, "role_not_found", undefined, 404);
      }

      return sendSuccess<IGetServerRoleResponse>(response, { role: ServerRoleService.transformToResponse(role) });
    } catch (error) {
      next(error);
    }
  };

  /**
   * create a new role in a server
   * requires create_roles; the new role can only carry permissions the creator has
   */
  static createRole = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const { name, color, permissions = {}, defaultChannelPermissions = {} } = request.body;

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      // validate role name
      const nameValidation = ServerRoleService.validateRoleName(name);
      if (!nameValidation.valid) {
        return sendError(response, nameValidation.error || "invalid_parameters");
      }

      // validate color if provided
      if (color) {
        const colorValidation = ServerRoleService.validateColor(color);
        if (!colorValidation.valid) {
          return sendError(response, colorValidation.error || "invalid_preferences");
        }
      }

      if (await ServerRoleService.isNameTaken(serverId, name)) {
        return sendError(response, "role_name_taken", "a role with that name already exists", 409);
      }

      const serverPermissionMask = ServerRoleService.serverMaskFromFlags(permissions);
      const defaultChannelPermissionMask = ServerRoleService.channelMaskFromFlags(defaultChannelPermissions);

      const authority = await ServerRoleService.getAuthority(serverId, request.user.id, isInstanceAdmin(request));
      const grantProblem = ServerRoleService.checkCanGrant(authority, {
        server: serverPermissionMask,
        channel: defaultChannelPermissionMask,
      });
      if (grantProblem) return sendRuleError(response, grantProblem);

      const role = await ServerRoleService.create({
        serverId,
        name: name.trim(),
        color,
        serverPermissionMask,
        defaultChannelPermissionMask,
      });

      await AuditLogService.record(
        serverId,
        request.user.id,
        "role_create",
        { type: "role", id: role.id, name: role.name },
        {
          ...(color ? { color } : {}),
          ...AuditLogService.permissionChanges(
            { server: 0n, channel: 0n },
            { server: serverPermissionMask, channel: defaultChannelPermissionMask },
          ),
        },
      );

      // no one has it yet, so no one's permissions changed; members and other instances still list it
      await AccessAnnounceService.rolesChanged(serverId);

      return sendSuccess<ICreateServerRoleResponse>(
        response,
        { role: ServerRoleService.transformToResponse(role) },
        201,
      );
    } catch (error) {
      next(error);
    }
  };

  /**
   * update a role
   * requires update_roles, a role below the editor's own, and any newly
   * granted permission to be one the editor has
   */
  static updateRole = async (request, response, next) => {
    try {
      const roleId = parseInt(request.params.roleId);
      const serverId = parseInt(request.params.serverId);
      const { name, color, permissions, defaultChannelPermissions } = request.body;

      if (isNaN(roleId) || isNaN(serverId)) {
        return sendError(response, "invalid_parameters");
      }

      const role = await ServerRoleService.getById(roleId);
      if (!role || role.serverId !== serverId) {
        return sendError(response, "role_not_found", undefined, 404);
      }

      const authority = await ServerRoleService.getAuthority(serverId, request.user.id, isInstanceAdmin(request));
      const changesPermissions =
        (permissions && typeof permissions === "object") ||
        (defaultChannelPermissions && typeof defaultChannelPermissions === "object");

      // the owner role's permissions are fixed; the owner may still rename or recolour it
      if (role.systemKey === "owner") {
        if (changesPermissions || !authority.canManageEveryRole) {
          return sendError(
            response,
            "system_role_locked",
            "the owner role always has every permission; only its name and colour can change",
            403,
          );
        }
      } else {
        const manageProblem = ServerRoleService.checkCanManageRole(authority, role);
        if (manageProblem) return sendRuleError(response, manageProblem);
      }

      const updates: any = {};

      // validate and update name
      if (name !== undefined) {
        const nameValidation = ServerRoleService.validateRoleName(name);
        if (!nameValidation.valid) {
          return sendError(response, nameValidation.error || "invalid_parameters");
        }
        if (await ServerRoleService.isNameTaken(serverId, name, roleId)) {
          return sendError(response, "role_name_taken", "a role with that name already exists", 409);
        }
        updates.name = name.trim();
      }

      // validate and update color
      if (color !== undefined) {
        if (color === null) {
          updates.color = null;
        } else {
          const colorValidation = ServerRoleService.validateColor(color);
          if (!colorValidation.valid) {
            return sendError(response, colorValidation.error || "invalid_preferences");
          }
          updates.color = color;
        }
      }

      const previous = {
        server: parsePermissionMask(role.serverPermissionMask),
        channel: parsePermissionMask(role.defaultChannelPermissionMask),
      };
      const next = { ...previous };

      // update server permissions if provided
      if (permissions && typeof permissions === "object") {
        next.server = ServerRoleService.serverMaskFromFlags(permissions);
        updates.serverPermissionMask = next.server;
      }

      // update default channel permissions if provided
      if (defaultChannelPermissions && typeof defaultChannelPermissions === "object") {
        next.channel = ServerRoleService.channelMaskFromFlags(defaultChannelPermissions);
        updates.defaultChannelPermissionMask = next.channel;
      }

      if (Object.keys(updates).length === 0) {
        return sendError(response, "invalid_parameters", "No changes provided");
      }

      const grantProblem = ServerRoleService.checkCanGrant(authority, next, previous);
      if (grantProblem) return sendRuleError(response, grantProblem);

      // new masks can let the role's holders into channels they could not see
      const changesMasks =
        updates.serverPermissionMask !== undefined || updates.defaultChannelPermissionMask !== undefined;
      const holders = changesMasks ? await ServerRoleService.getRoleMemberIds(serverId, roleId) : [];
      const updated = await ChannelReadService.applyAccessChange(serverId, holders, () =>
        ServerRoleService.update(roleId, updates),
      );
      if (!updated) {
        return sendError(response, "role_not_found", undefined, 404);
      }
      // if any permission masks changed, invalidate the role
      if (changesMasks) {
        // invalidate cached permissions whenever the role's masks change
        await PermissionService.invalidateRolePermissions(serverId, roleId);
        await ChannelService.emitServerChannelsUpdated(serverId);
      }

      await AccessAnnounceService.rolesChanged(serverId);
      if (changesMasks) await AccessAnnounceService.accessChanged(serverId, holders);

      const details: Record<string, unknown> = AuditLogService.permissionChanges(previous, next);
      if (updates.name !== undefined && updates.name !== role.name)
        details.name = { from: role.name, to: updates.name };
      if (updates.color !== undefined && updates.color !== role.color) {
        details.color = { from: role.color, to: updates.color };
      }
      if (Object.keys(details).length > 0) {
        await AuditLogService.record(
          serverId,
          request.user.id,
          "role_update",
          { type: "role", id: roleId, name: updated.name },
          details,
        );
      }

      return sendSuccess<IUpdateServerRoleResponse>(response, { role: ServerRoleService.transformToResponse(updated) });
    } catch (error) {
      next(error);
    }
  };

  /**
   * delete a role
   * requires delete_roles and a role below the deleter's own
   */
  static deleteRole = async (request, response, next) => {
    try {
      const roleId = parseInt(request.params.roleId);
      const serverId = parseInt(request.params.serverId);

      if (isNaN(roleId) || isNaN(serverId)) {
        return sendError(response, "invalid_parameters");
      }

      const role = await ServerRoleService.getById(roleId);
      if (!role || role.serverId !== serverId) {
        return sendError(response, "role_not_found", undefined, 404);
      }

      const deleteProblem = await ServerRoleService.checkDeletable(serverId, roleId);
      if (deleteProblem) return sendRuleError(response, deleteProblem);

      const authority = await ServerRoleService.getAuthority(serverId, request.user.id, isInstanceAdmin(request));
      const manageProblem = ServerRoleService.checkCanManageRole(authority, role);
      if (manageProblem) return sendRuleError(response, manageProblem);

      // a deny on the role may have been all that kept its holders out of a channel
      const holders = await ServerRoleService.getRoleMemberIds(serverId, roleId);
      const deleted = await ChannelReadService.applyAccessChange(serverId, holders, () =>
        ServerRoleService.delete(roleId),
      );
      if (!deleted) {
        return sendError(response, "role_not_found", undefined, 404);
      }
      // role gone; invalidate cache for everyone who might have had it
      try {
        await PermissionService.invalidateRolePermissions(serverId, roleId);
      } catch (e) {
        throw e;
      }

      await ChannelService.emitServerChannelsUpdated(serverId);
      await AccessAnnounceService.rolesChanged(serverId);
      await AccessAnnounceService.memberRolesChanged(serverId, holders);
      await AccessAnnounceService.accessChanged(serverId, holders);
      await AuditLogService.record(
        serverId,
        request.user.id,
        "role_delete",
        { type: "role", id: roleId, name: role.name },
        { heldBy: holders.length },
      );

      return sendSuccess<IDeleteServerRoleResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  /**
   * every role's allow and deny for one channel. Roles are readable by every
   * member, and so are these, for a channel the caller can see.
   */
  static listChannelOverrides = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const channelId = parseInt(request.params.channelId);
      if (isNaN(serverId) || isNaN(channelId)) {
        return sendError(response, "invalid_parameters");
      }

      const channel = await ChannelService.getById(channelId);
      if (!channel || channel.serverId !== serverId || !(await canSeeChannel(request, channelId))) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const overrides = await ChannelRoleService.listOverrides(channelId);
      return sendSuccess<IChannelRoleOverridesResponse>(response, { overrides });
    } catch (error) {
      next(error);
    }
  };

  /** every role's allow and deny for a category, which its synced channels follow */
  static listCategoryOverrides = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const categoryId = parseInt(request.params.categoryId);
      if (isNaN(serverId) || isNaN(categoryId)) {
        return sendError(response, "invalid_parameters");
      }
      if (!(await CategoryService.verifyCategoryBelongsToServer(categoryId, serverId))) {
        return sendError(response, "category_not_found", undefined, 404);
      }

      const overrides = await CategoryPermissionService.listOverrides(categoryId);
      return sendSuccess<IChannelRoleOverridesResponse>(response, { overrides });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Set a role's override for a category, under the same rules as a channel's.
   * Every channel synced with the category is given the change.
   */
  static setCategoryRoleOverride = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const categoryId = parseInt(request.params.categoryId);
      const roleId = parseInt(request.params.roleId);
      if (isNaN(serverId) || isNaN(categoryId) || isNaN(roleId)) {
        return sendError(response, "invalid_parameters");
      }

      const [role, category] = await Promise.all([
        ServerRoleService.getById(roleId),
        CategoryService.getById(categoryId),
      ]);
      if (!role || role.serverId !== serverId) {
        return sendError(response, "role_not_found", undefined, 404);
      }
      if (!category || category.serverId !== serverId) {
        return sendError(response, "category_not_found", undefined, 404);
      }

      const { allow = {}, deny = {} } = request.body as {
        allow?: Record<string, boolean>;
        deny?: Record<string, boolean>;
      };
      const allowMask = ServerRoleService.channelMaskFromFlags(allow);
      const denyMask = ServerRoleService.channelMaskFromFlags(deny);

      // as on a channel: a private category's rows are its access list
      if (category.isPrivate && !(await CategoryPermissionService.getOverride(categoryId, roleId))) {
        return sendError(
          response,
          "invalid_parameters",
          "add the role to this private category's access list before overriding its permissions",
          409,
        );
      }

      const authority = await ServerRoleService.getAuthority(serverId, request.user.id, isInstanceAdmin(request));
      const problem =
        ServerRoleService.checkCanManageRole(authority, role) ||
        ServerRoleService.checkCanGrant(authority, { server: 0n, channel: allowMask });
      if (problem) return sendRuleError(response, problem);

      const holders = await ServerRoleService.getRoleMemberIds(serverId, roleId);
      const synced = await ChannelReadService.applyAccessChange(serverId, holders, async () => {
        await CategoryPermissionService.setOverride(
          serverId,
          categoryId,
          roleId,
          allowMask,
          denyMask,
          !!category.isPrivate,
        );
        return CategoryPermissionService.syncChannels(serverId, categoryId);
      });

      await AuditLogService.record(
        serverId,
        request.user.id,
        "category_overrides_update",
        { type: "category", id: categoryId, name: category.name },
        {
          role: { id: roleId, name: role.name },
          allow: AuditLogService.permissionNames(allowMask, "channel"),
          deny: AuditLogService.permissionNames(denyMask, "channel"),
          syncedChannels: synced.length,
        },
      );

      await ChannelService.emitServerChannelsUpdated(serverId);
      await AccessAnnounceService.accessChanged(serverId, holders);

      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };

  /**
   * set or update a channel-specific permission override for a role
   * requires update_roles, a role below the editor's own, and only
   * permissions the editor has may be allowed
   */
  static setChannelRoleOverride = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const channelId = parseInt(request.params.channelId);
      const roleId = parseInt(request.params.roleId);

      if (isNaN(serverId) || isNaN(channelId) || isNaN(roleId)) {
        return sendError(response, "invalid_parameters");
      }

      const [role, channel] = await Promise.all([ServerRoleService.getById(roleId), ChannelService.getById(channelId)]);
      if (!role || role.serverId !== serverId) {
        return sendError(response, "role_not_found", undefined, 404);
      }
      // a channel the caller cannot see is one that does not exist, as when editing it
      if (!channel || channel.serverId !== serverId || !(await canSeeChannel(request, channelId))) {
        return sendError(response, "channel_not_found", undefined, 404);
      }

      const { allow = {}, deny = {} } = request.body as {
        allow?: Record<string, boolean>;
        deny?: Record<string, boolean>;
      };

      const allowMask = ServerRoleService.channelMaskFromFlags(allow);
      const denyMask = ServerRoleService.channelMaskFromFlags(deny);

      // On a private channel an override row is also a place on the access
      // list. Letting an override create one would change who can see the
      // channel as a side effect, so that stays with the access list.
      if (channel.isPrivate && !(await ChannelRoleService.getOverride(serverId, channelId, roleId))) {
        return sendError(
          response,
          "invalid_parameters",
          "add the role to this private channel's access list before overriding its permissions",
          409,
        );
      }

      const authority = await ServerRoleService.getAuthority(serverId, request.user.id, isInstanceAdmin(request));
      const problem =
        ServerRoleService.checkCanManageRole(authority, role) ||
        ServerRoleService.checkCanGrant(authority, { server: 0n, channel: allowMask });
      if (problem) return sendRuleError(response, problem);

      const holders = await ServerRoleService.getRoleMemberIds(serverId, roleId);
      await ChannelReadService.applyAccessChange(serverId, holders, async () => {
        await ChannelRoleService.setOverride(serverId, channelId, roleId, allowMask, denyMask, !!channel.isPrivate);
        // given permissions of its own, the channel stops following its category
        await CategoryPermissionService.unsync([channelId]);
      });

      await AuditLogService.record(
        serverId,
        request.user.id,
        "channel_overrides_update",
        { type: "channel", id: channelId, name: channel.name },
        {
          role: { id: roleId, name: role.name },
          allow: AuditLogService.permissionNames(allowMask, "channel"),
          deny: AuditLogService.permissionNames(denyMask, "channel"),
        },
      );

      try {
        await PermissionService.invalidateChannelPermissions(serverId, channelId);
      } catch (e) {
        throw e;
      }

      await ChannelService.emitServerChannelsUpdated(serverId);
      await AccessAnnounceService.accessChanged(serverId, holders);

      return sendSuccess(response, {});
    } catch (error) {
      next(error);
    }
  };

  /**
   * assign a role to a server member
   * requires assign_roles
   * enforces role hierarchy - cannot assign roles equal to or higher than user's own authority
   */
  static assignRoleToMember = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const userId = parseInt(request.params.userId);
      const requestingUserId = request.user?.id;
      const { roleId } = request.body;

      if (isNaN(serverId) || isNaN(userId) || !roleId || isNaN(roleId)) {
        return sendError(response, "invalid_parameters");
      }

      // verify role exists and belongs to this server
      const role = await ServerRoleService.getById(roleId);
      if (!role || role.serverId !== serverId) {
        return sendError(response, "role_not_found", undefined, 404);
      }

      // check role hierarchy - user cannot assign roles at or above their authority level
      const hierarchyCheck = await ServerRoleService.validateCanManageRole(
        serverId,
        requestingUserId,
        roleId,
        "assign",
        isInstanceAdmin(request),
      );
      if (!hierarchyCheck.canManage) {
        return sendError(
          response,
          (hierarchyCheck.error as any) || "insufficient_permissions",
          hierarchyCheck.message,
          hierarchyCheck.status ?? 403,
        );
      }

      try {
        await ChannelReadService.applyAccessChange(serverId, [userId], () =>
          ServerMemberService.assignRoleToMember(serverId, userId, roleId),
        );
        // update cache for this user
        try {
          await PermissionService.invalidateServerMember(serverId, userId);
        } catch (e) {
          // best-effort
          throw e;
        }
      } catch (err: any) {
        if (err.message.includes("already has this role")) {
          return sendError(response, "member_already_has_role");
        }
        if (err.message.includes("server member not found")) {
          return sendError(response, "member_not_found", undefined, 404);
        }
        throw err;
      }

      await ChannelService.emitServerChannelsUpdatedToUsers(serverId, [userId]);
      await AccessAnnounceService.memberRolesChanged(serverId, [userId]);
      await AccessAnnounceService.accessChanged(serverId, [userId]);
      await AuditLogService.record(
        serverId,
        requestingUserId,
        "member_roles_update",
        { type: "user", id: userId, name: await AuditLogService.userName(userId) },
        { added: [role.name] },
      );

      return sendSuccess<IAssignRoleResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  /**
   * remove a role from a server member
   * requires assign_roles
   * enforces role hierarchy - cannot remove roles equal to or higher than user's own authority
   */
  static removeRoleFromMember = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const userId = parseInt(request.params.userId);
      const requestingUserId = request.user?.id;
      const roleId = parseInt(request.params.roleId);

      if (isNaN(serverId) || isNaN(userId) || isNaN(roleId)) {
        return sendError(response, "invalid_parameters");
      }

      // verify role exists and belongs to this server
      const role = await ServerRoleService.getById(roleId);
      if (!role || role.serverId !== serverId) {
        return sendError(response, "role_not_found", undefined, 404);
      }

      // check role hierarchy - user cannot remove roles at or above their authority level
      const hierarchyCheck = await ServerRoleService.validateCanManageRole(
        serverId,
        requestingUserId,
        roleId,
        "remove",
        isInstanceAdmin(request),
      );
      if (!hierarchyCheck.canManage) {
        return sendError(
          response,
          (hierarchyCheck.error as any) || "insufficient_permissions",
          hierarchyCheck.message,
          hierarchyCheck.status ?? 403,
        );
      }

      try {
        // taking a role away reveals a channel when the role carried its deny
        const removed = await ChannelReadService.applyAccessChange(serverId, [userId], () =>
          ServerMemberService.removeRoleFromMember(serverId, userId, roleId),
        );
        if (!removed) {
          return sendError(response, "member_does_not_have_role");
        }
        // invalidate cache for this user
        try {
          await PermissionService.invalidateServerMember(serverId, userId);
        } catch (e) {
          throw e;
        }
      } catch (err: any) {
        if (err.message.includes("server member not found")) {
          return sendError(response, "member_not_found", undefined, 404);
        }
        throw err;
      }

      await ChannelService.emitServerChannelsUpdatedToUsers(serverId, [userId]);
      await AccessAnnounceService.memberRolesChanged(serverId, [userId]);
      await AccessAnnounceService.accessChanged(serverId, [userId]);
      await AuditLogService.record(
        serverId,
        requestingUserId,
        "member_roles_update",
        { type: "user", id: userId, name: await AuditLogService.userName(userId) },
        { removed: [role.name] },
      );

      return sendSuccess<IRemoveRoleResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  /**
   * get all roles for a server member
   */
  static getMemberRoles = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const userId = parseInt(request.params.userId);

      if (isNaN(serverId) || isNaN(userId)) {
        return sendError(response, "invalid_parameters");
      }

      const roles = await ServerMemberService.getRolesForUser(serverId, userId);

      return sendSuccess<IGetMemberRolesResponse>(response, { roles });
    } catch (error) {
      next(error);
    }
  };

  /**
   * replace every role a member holds
   * requires assign_roles; every role being added or taken away must be one
   * the caller may manage, and roles they cannot manage stay as they are
   */
  static setMemberRoles = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const userId = parseInt(request.params.userId);
      const { roleIds } = request.body ?? {};

      if (isNaN(serverId) || isNaN(userId) || !Array.isArray(roleIds) || !roleIds.every(Number.isInteger)) {
        return sendError(response, "invalid_parameters", "roleIds must be an array of role ids");
      }

      const membership = await ServerMemberService.checkMembership(serverId, userId);
      if (!membership) {
        return sendError(response, "member_not_found", undefined, 404);
      }

      const serverRoles = await ServerRoleService.list(serverId);
      const rolesById = new Map<number, any>(serverRoles.map((role) => [role.id, role]));
      if (roleIds.some((roleId) => !rolesById.has(roleId))) {
        return sendError(response, "role_not_found", undefined, 404);
      }

      const current = new Set<number>((await ServerMemberService.getRolesForUser(serverId, userId)).map((r) => r.id));
      const wanted = new Set<number>(roleIds);
      const changed = [
        ...Array.from(wanted).filter((roleId) => !current.has(roleId)),
        ...Array.from(current).filter((roleId) => !wanted.has(roleId)),
      ];

      const authority = await ServerRoleService.getAuthority(serverId, request.user.id, isInstanceAdmin(request));
      for (const roleId of changed) {
        const role = rolesById.get(roleId);
        const problem = wanted.has(roleId)
          ? ServerRoleService.checkCanAssignRole(authority, role)
          : ServerRoleService.checkCanManageRole(authority, role);
        if (problem) return sendRuleError(response, problem);
      }

      await ChannelReadService.applyAccessChange(serverId, changed.length ? [userId] : [], () =>
        ServerRoleService.setMemberRoles(serverId, userId, Array.from(wanted)),
      );

      if (changed.length) {
        await ChannelService.emitServerChannelsUpdatedToUsers(serverId, [userId]);
        await AccessAnnounceService.memberRolesChanged(serverId, [userId]);
        await AccessAnnounceService.accessChanged(serverId, [userId]);
        const names = (ids: number[]) => ids.map((roleId) => rolesById.get(roleId)?.name);
        const added = changed.filter((roleId) => wanted.has(roleId));
        const removed = changed.filter((roleId) => !wanted.has(roleId));
        await AuditLogService.record(
          serverId,
          request.user.id,
          "member_roles_update",
          { type: "user", id: userId, name: await AuditLogService.userName(userId) },
          { ...(added.length ? { added: names(added) } : {}), ...(removed.length ? { removed: names(removed) } : {}) },
        );
      }

      const roles = await ServerMemberService.getRolesForUser(serverId, userId);
      return sendSuccess<ISetMemberRolesResponse>(response, { roles });
    } catch (error) {
      next(error);
    }
  };

  /**
   * user ids of everyone holding a role
   */
  static getRoleMembers = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const roleId = parseInt(request.params.roleId);

      if (isNaN(serverId) || isNaN(roleId)) {
        return sendError(response, "invalid_parameters");
      }

      const role = await ServerRoleService.getById(roleId);
      if (!role || role.serverId !== serverId) {
        return sendError(response, "role_not_found", undefined, 404);
      }

      const userIds = await ServerRoleService.getRoleMemberIds(serverId, roleId);
      return sendSuccess<IRoleMembersResponse>(response, { userIds });
    } catch (error) {
      next(error);
    }
  };

  /**
   * replace everyone holding a role
   * requires assign_roles and a role below the caller's own
   */
  static setRoleMembers = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      const roleId = parseInt(request.params.roleId);
      if (isNaN(serverId) || isNaN(roleId)) {
        return sendError(response, "invalid_parameters", "invalid server or role id");
      }
      const userIds = await userIdsFromGuids(request.body?.userGuids);
      if (!userIds) return sendError(response, "user_not_found", undefined, 404);

      const role = await ServerRoleService.getById(roleId);
      if (!role || role.serverId !== serverId) {
        return sendError(response, "role_not_found", undefined, 404);
      }

      const authority = await ServerRoleService.getAuthority(serverId, request.user.id, isInstanceAdmin(request));
      const problem = ServerRoleService.checkCanManageRole(authority, role);
      if (problem) return sendRuleError(response, problem);

      // everyone gaining the role, and everyone losing it - a deny can go with it
      const holders = await ServerRoleService.getRoleMemberIds(serverId, roleId);
      const current = new Set(holders);
      if (userIds.some((userId) => !current.has(userId))) {
        const grantProblem = ServerRoleService.checkCanAssignRole(authority, role);
        if (grantProblem) return sendRuleError(response, grantProblem);
      }
      const { added, removed } = await ChannelReadService.applyAccessChange(
        serverId,
        Array.from(new Set<number>([...holders, ...userIds])),
        () => ServerRoleService.setRoleMembers(serverId, roleId, userIds),
      );

      if (added.length || removed.length) {
        await ChannelService.emitServerChannelsUpdatedToUsers(serverId, [...added, ...removed]);
        await AccessAnnounceService.memberRolesChanged(serverId, [...added, ...removed]);
        await AccessAnnounceService.accessChanged(serverId, [...added, ...removed]);
        await AuditLogService.record(
          serverId,
          request.user.id,
          "member_roles_update",
          { type: "role", id: roleId, name: role.name },
          {
            ...(added.length ? { membersAdded: await AuditLogService.userNames(added) } : {}),
            ...(removed.length ? { membersRemoved: await AuditLogService.userNames(removed) } : {}),
          },
        );
      }

      return sendSuccess<ISetRoleMembersResponse>(response, { added, removed });
    } catch (error) {
      next(error);
    }
  };

  /**
   * update role positions (batch reorder for multiple roles)
   * requires update_roles
   * note: the role at position 0 (the owner role) cannot be moved, and nobody
   * but the owner can move a role to or from above their own highest role
   */
  static updateRolePositions = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      // accept both raw array and wrapped { updates: [...] } format
      let updates = Array.isArray(request.body) ? request.body : request.body?.updates;

      if (isNaN(serverId)) {
        return sendError(response, "invalid_parameters", "invalid server id");
      }

      if (!Array.isArray(updates) || updates.length === 0) {
        return sendError(response, "invalid_parameters", "updates must be a non-empty array");
      }

      // validate all updates
      for (const update of updates) {
        const { roleId, position } = update;
        if (!Number.isInteger(roleId) || !Number.isInteger(position) || position < 0) {
          return sendError(response, "invalid_parameters", "each update must have valid roleId and position");
        }
      }

      // find the role that should be at position 0
      const posZeroUpdate = updates.find((u) => u.position === 0);
      if (!posZeroUpdate) {
        return sendError(response, "invalid_parameters", "position 0 must be assigned to a role", 400);
      }

      // get the current position 0 role for this server
      const currentPosZeroRole = await ServerRoleService.getByPosition(serverId, 0);
      if (!currentPosZeroRole) {
        return sendError(response, "invalid_parameters", "server has no role at position 0", 400);
      }

      // ensure the role being moved to position 0 is the same role that is currently there
      if (posZeroUpdate.roleId !== currentPosZeroRole.id) {
        return sendError(response, "invalid_parameters", "cannot move a different role to position 0", 400);
      }

      const serverRoles = await ServerRoleService.list(serverId);
      const rolesById = new Map<number, any>(serverRoles.map((role) => [role.id, role]));
      if (updates.some((update) => !rolesById.has(update.roleId))) {
        return sendError(response, "role_not_found", undefined, 404);
      }

      // below the owner, a role can only be moved within the part of the list
      // under the mover's own highest role
      const authority = await ServerRoleService.getAuthority(serverId, request.user.id, isInstanceAdmin(request));
      if (!authority.canManageEveryRole) {
        for (const update of updates) {
          const role = rolesById.get(update.roleId);
          if (role.position === update.position) continue;
          if (role.position <= authority.highestPosition || update.position <= authority.highestPosition) {
            return sendError(
              response,
              "insufficient_permissions",
              "you can only reorder roles below your own highest role",
              403,
            );
          }
        }
      }

      // update all roles in a transaction
      const updatedRoles: any[] = [];
      for (const update of updates) {
        const updated = await ServerRoleService.update(update.roleId, { position: update.position });
        if (updated) {
          updatedRoles.push(updated);
        }
      }

      // sort by position
      updatedRoles.sort((a, b) => a.position - b.position);

      // order decides who may manage whom, not what anyone can see
      await AccessAnnounceService.rolesChanged(serverId);

      return sendSuccess<IUpdateRolePositionsResponse>(response, {
        roles: updatedRoles.map(ServerRoleService.transformToResponse),
      });
    } catch (error) {
      next(error);
    }
  };
}
