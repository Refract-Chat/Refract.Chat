import database from "../../models";
const { ServerRole, ServerMember, ServerMemberRole, ChannelServerRole, CategoryServerRole, Server, User, sequelize } =
  database;

import {
  ALL_CHANNEL_PERMISSIONS,
  MAX_NAME_LENGTH,
  ALL_SERVER_PERMISSIONS,
  IServerRole,
  IServerRoleWithMasks,
  ChannelPermission,
  ServerPermission,
  channelPermissions,
  expandServerPermissions,
  parsePermissionMask,
  serializePermissions,
  serverPermissions,
} from "@refract-chat/sdk";
import PermissionService from "./permission";
import { generateGuid } from "../lib/utils";
import { ApplicationError } from "../lib/applicationError";

/**
 * What one member may do to roles in a server.
 *
 * `canManageEveryRole` is the owner (and instance admins): they sit above the
 * hierarchy. Everyone else, admins included, can only touch roles strictly
 * below their own highest role, and can only hand out permissions they hold.
 */
export interface IRoleAuthority {
  canManageEveryRole: boolean;
  // lowest position among the member's roles; Infinity when they hold none
  highestPosition: number;
  // what the member may grant, expanded (admins may grant everything)
  grantableServerMask: bigint;
  grantableChannelMask: bigint;
}

export type RoleRuleError = {
  code: "role_not_found" | "insufficient_permissions" | "system_role_locked" | "permission_not_held";
  message: string;
  status: number;
};

export default class ServerRoleService {
  /** the masks are stored serialized; a role saved without one has none */
  static transformToResponse(role): IServerRoleWithMasks {
    const roleData = role.toJSON ? role.toJSON() : role;
    return {
      ...roleData,
      serverPermissionMask: roleData.serverPermissionMask || "0",
      defaultChannelPermissionMask: roleData.defaultChannelPermissionMask || "0",
    };
  }

  static async list(serverId: number) {
    return ServerRole.findAll({ where: { serverId }, order: [["position", "ASC"]] });
  }

  static async getById(roleId: number) {
    return ServerRole.findByPk(roleId);
  }

  static async getByPosition(serverId: number, position: number) {
    return ServerRole.findOne({ where: { serverId, position } });
  }

  static async create(payload: {
    serverId: number;
    name: string;
    color?: string;
    serverPermissionMask?: bigint;
    defaultChannelPermissionMask?: bigint;
    position?: number;
  }) {
    // new roles start at the bottom, below every existing role: position 0
    // belongs to the owner role, and a new role should not outrank anyone
    let position = payload.position;
    if (position === undefined) {
      const lowest = await ServerRole.max("position", { where: { serverId: payload.serverId } });
      position = typeof lowest === "number" && Number.isFinite(lowest) ? lowest + 1 : 0;
    }

    // masks are stored as given; superseded bits such as manage_channels are
    // expanded when read (expandServerPermissions), not rewritten here
    return ServerRole.create({
      guid: generateGuid("role"),
      serverId: payload.serverId,
      name: payload.name,
      color: payload.color || null,
      serverPermissionMask: serializePermissions(payload.serverPermissionMask ?? 0n),
      defaultChannelPermissionMask: serializePermissions(payload.defaultChannelPermissionMask ?? 0n),
      position,
    });
  }

  static async update(roleId: number, changes: Partial<any>) {
    const role = await ServerRole.findByPk(roleId);
    if (!role) return null;

    // serialize permission masks if they're being updated
    if (changes.serverPermissionMask !== undefined) {
      changes.serverPermissionMask = serializePermissions(BigInt(changes.serverPermissionMask || 0n));
    }
    if (changes.defaultChannelPermissionMask !== undefined) {
      changes.defaultChannelPermissionMask = serializePermissions(BigInt(changes.defaultChannelPermissionMask || 0n));
    }

    await role.update(changes);
    return role;
  }

  /**
   * delete a role along with everything that points at it. Done by hand
   * because SQLite does not cascade these.
   */
  static async delete(roleId: number) {
    return sequelize.transaction(async (transaction: any) => {
      await ServerMemberRole.destroy({ where: { roleId }, transaction });
      await ChannelServerRole.destroy({ where: { roleId }, transaction });
      await CategoryServerRole.destroy({ where: { roleId }, transaction });
      const deleted = await ServerRole.destroy({ where: { id: roleId }, transaction });
      return deleted > 0;
    });
  }

  /**
   * Whether a role may be deleted at all, regardless of who asks: the owner
   * role follows ownership, and the role new members are given has to exist.
   */
  static async checkDeletable(serverId: number, roleId: number): Promise<RoleRuleError | null> {
    const role = await ServerRole.findByPk(roleId);
    if (!role || role.serverId !== serverId) {
      return { code: "role_not_found", message: "role not found", status: 404 };
    }
    if (role.systemKey === "owner") {
      return { code: "system_role_locked", message: "the owner role cannot be deleted", status: 400 };
    }
    const server = await Server.findByPk(serverId, { attributes: ["id", "defaultRoleId"] });
    if (server?.defaultRoleId === roleId) {
      return {
        code: "system_role_locked",
        message: "new members are given this role, so it cannot be deleted",
        status: 400,
      };
    }
    return null;
  }

  /**
   * validate that role name is not empty and within length constraints
   */
  static validateRoleName(name: string): { valid: boolean; error?: "name_required" | "invalid_parameters" } {
    if (!name || name.trim().length === 0) {
      return { valid: false, error: "name_required" };
    }
    if (name.trim().length > MAX_NAME_LENGTH) {
      return { valid: false, error: "invalid_parameters" };
    }
    return { valid: true };
  }

  /** role names are unique within a server, ignoring case */
  static async isNameTaken(serverId: number, name: string, exceptRoleId?: number): Promise<boolean> {
    const roles = await ServerRole.findAll({ where: { serverId }, attributes: ["id", "name"] });
    const wanted = name.trim().toLowerCase();
    return roles.some((role) => role.id !== exceptRoleId && String(role.name).toLowerCase() === wanted);
  }

  /**
   * validate color is in valid hex format
   */
  static validateColor(color?: string | null): { valid: boolean; error?: "invalid_preferences" } {
    if (!color) {
      return { valid: true };
    }
    // simple hex color validation: #RRGGBB
    if (!/^#[0-9A-Fa-f]{6}$/.test(color)) {
      return { valid: false, error: "invalid_preferences" };
    }
    return { valid: true };
  }

  /**
   * Turn `{ permission_name: true }` into a mask, ignoring unknown names and
   * anything not set to exactly true.
   */
  static serverMaskFromFlags(flags: unknown): bigint {
    if (!flags || typeof flags !== "object") return 0n;
    return Object.entries(flags as Record<string, unknown>).reduce((mask, [key, value]) => {
      if (value !== true || !(key in serverPermissions)) return mask;
      return mask | serverPermissions[key as ServerPermission];
    }, 0n);
  }

  static channelMaskFromFlags(flags: unknown): bigint {
    if (!flags || typeof flags !== "object") return 0n;
    return Object.entries(flags as Record<string, unknown>).reduce((mask, [key, value]) => {
      if (value !== true || !(key in channelPermissions)) return mask;
      return mask | channelPermissions[key as ChannelPermission];
    }, 0n);
  }

  /**
   * work out what a member may do to roles; see IRoleAuthority
   */
  static async getAuthority(serverId: number, userId: number, isInstanceAdmin = false): Promise<IRoleAuthority> {
    const server = await Server.findByPk(serverId, { attributes: ["id", "createdBy"] });
    const isOwner = server?.createdBy === Number(userId);

    if (isOwner || isInstanceAdmin) {
      return {
        canManageEveryRole: true,
        highestPosition: -1,
        grantableServerMask: ALL_SERVER_PERMISSIONS,
        grantableChannelMask: ALL_CHANNEL_PERMISSIONS,
      };
    }

    const roles = await PermissionService.getRolesForUser(serverId, userId);
    const serverMask = expandServerPermissions(
      roles.reduce((mask, role) => mask | parsePermissionMask(role.serverPermissionMask), 0n),
    );
    const isAdmin = (serverMask & serverPermissions.server_admin) === serverPermissions.server_admin;
    const channelMask = isAdmin
      ? ALL_CHANNEL_PERMISSIONS
      : roles.reduce((mask, role) => mask | parsePermissionMask(role.defaultChannelPermissionMask), 0n);

    return {
      canManageEveryRole: false,
      highestPosition: roles.reduce((highest, role) => Math.min(highest, role.position), Infinity),
      grantableServerMask: serverMask,
      grantableChannelMask: channelMask,
    };
  }

  /**
   * Whether the holder of `authority` may change, assign or delete `role`.
   * The owner role is never managed by hand, not even by the owner.
   */
  static checkCanManageRole(
    authority: IRoleAuthority,
    role: { position: number; systemKey?: string | null },
  ): RoleRuleError | null {
    if (role.systemKey === "owner") {
      return {
        code: "system_role_locked",
        message: "the owner role follows server ownership and cannot be assigned or changed",
        status: 403,
      };
    }
    if (authority.canManageEveryRole) return null;
    if (role.position <= authority.highestPosition) {
      return {
        code: "insufficient_permissions",
        message: "Cannot assign or manage roles equal to or higher than your own authority level",
        status: 403,
      };
    }
    return null;
  }

  /**
   * Permissions being added to a role must be ones the editor holds. Bits the
   * role already had are left alone, so an editor can still change the rest.
   */
  static checkCanGrant(
    authority: IRoleAuthority,
    next: { server: bigint; channel: bigint },
    previous: { server: bigint; channel: bigint } = { server: 0n, channel: 0n },
  ): RoleRuleError | null {
    const addedServer = expandServerPermissions(next.server) & ~expandServerPermissions(previous.server);
    const addedChannel = next.channel & ~previous.channel;

    const missingServer = (Object.keys(serverPermissions) as ServerPermission[]).filter(
      (key) =>
        (addedServer & serverPermissions[key]) !== 0n &&
        (authority.grantableServerMask & serverPermissions[key]) === 0n,
    );
    const missingChannel = (Object.keys(channelPermissions) as ChannelPermission[]).filter(
      (key) =>
        (addedChannel & channelPermissions[key]) !== 0n &&
        (authority.grantableChannelMask & channelPermissions[key]) === 0n,
    );

    const missing = [...missingServer, ...missingChannel];
    if (missing.length === 0) return null;
    return {
      code: "permission_not_held",
      message: `you can only grant permissions you have yourself: ${missing.join(", ")}`,
      status: 403,
    };
  }

  /** Assigning an existing role grants its permissions too, regardless of its position. */
  static checkCanAssignRole(
    authority: IRoleAuthority,
    role: Pick<IServerRole, "position" | "systemKey" | "serverPermissionMask" | "defaultChannelPermissionMask">,
  ): RoleRuleError | null {
    return (
      this.checkCanManageRole(authority, role) ??
      this.checkCanGrant(authority, {
        server: parsePermissionMask(role.serverPermissionMask),
        channel: parsePermissionMask(role.defaultChannelPermissionMask),
      })
    );
  }

  /**
   * validate that a user can assign/manage another role
   * the owner (and instance admins) can manage any role except the owner role;
   * everyone else only roles below their own highest role. Assignments also
   * require the role's permissions to be ones the caller holds.
   */
  static async validateCanManageRole(
    serverId: number,
    requestingUserId: number,
    targetRoleId: number,
    actionType: "assign" | "remove",
    isInstanceAdmin = false,
  ): Promise<{ canManage: boolean; error?: string; message?: string; status?: number }> {
    const targetRole = await ServerRole.findByPk(targetRoleId);
    if (!targetRole || targetRole.serverId !== serverId) {
      return { canManage: false, error: "role_not_found", status: 404 };
    }

    const authority = await this.getAuthority(serverId, requestingUserId, isInstanceAdmin);
    const problem =
      actionType === "assign"
        ? this.checkCanAssignRole(authority, targetRole)
        : this.checkCanManageRole(authority, targetRole);
    if (problem) {
      return { canManage: false, error: problem.code, message: problem.message, status: problem.status };
    }

    return { canManage: true };
  }

  /** user ids of everyone holding a role */
  static async getRoleMemberIds(serverId: number, roleId: number): Promise<number[]> {
    const rows = await ServerMemberRole.findAll({ where: { serverId, roleId }, attributes: ["userId"] });
    return rows.map((row) => row.userId);
  }

  /**
   * Make `userIds` exactly the members holding a role. Ids that are not
   * members of the server are ignored. Returns who changed, so the caller can
   * tell them.
   */
  static async setRoleMembers(
    serverId: number,
    roleId: number,
    userIds: number[],
  ): Promise<{ added: number[]; removed: number[] }> {
    const wanted = new Set(userIds);
    const members = await ServerMember.findAll({
      where: { serverId, userId: Array.from(wanted) },
      attributes: ["id", "userId"],
    });
    const memberIdByUser = new Map<number, number>(members.map((member) => [member.userId, member.id]));

    const current = new Set(await this.getRoleMemberIds(serverId, roleId));
    const added = Array.from(memberIdByUser.keys()).filter((userId) => !current.has(userId));
    const removed = Array.from(current).filter((userId) => !wanted.has(userId));

    if (
      (added.length || removed.length) &&
      (await User.findOne({
        where: { id: [...added, ...removed], isBot: true, instanceId: null },
        attributes: ["id"],
      }))
    ) {
      throw new ApplicationError("insufficient_permissions", "Manage bot roles in Server Settings > Bots.", 403);
    }

    await sequelize.transaction(async (transaction: any) => {
      if (removed.length) {
        await ServerMemberRole.destroy({ where: { serverId, roleId, userId: removed }, transaction });
      }
      for (const userId of added) {
        await ServerMemberRole.create(
          { serverId, roleId, userId, serverMemberId: memberIdByUser.get(userId) },
          { transaction },
        );
      }
    });

    await Promise.all(
      [...added, ...removed].map((userId) => PermissionService.invalidateServerMember(serverId, userId)),
    );
    return { added, removed };
  }

  /**
   * Make `roleIds` exactly the roles a member holds. The caller decides which
   * roles may be touched at all; see ServerRoleController.setMemberRoles.
   */
  static async setMemberRoles(
    serverId: number,
    userId: number,
    roleIds: number[],
  ): Promise<{ added: number[]; removed: number[] } | null> {
    if (await User.findOne({ where: { id: userId, isBot: true, instanceId: null }, attributes: ["id"] })) {
      throw new ApplicationError("insufficient_permissions", "Manage bot roles in Server Settings > Bots.", 403);
    }
    const member = await ServerMember.findOne({ where: { serverId, userId }, attributes: ["id"] });
    if (!member) return null;

    const wanted = new Set(roleIds);
    const currentRows = await ServerMemberRole.findAll({ where: { serverId, userId }, attributes: ["roleId"] });
    const current = new Set<number>(currentRows.map((row) => row.roleId));
    const added = Array.from(wanted).filter((roleId) => !current.has(roleId));
    const removed = Array.from(current).filter((roleId) => !wanted.has(roleId));

    await sequelize.transaction(async (transaction: any) => {
      if (removed.length) {
        await ServerMemberRole.destroy({ where: { serverId, userId, roleId: removed }, transaction });
      }
      for (const roleId of added) {
        await ServerMemberRole.create({ serverId, roleId, userId, serverMemberId: member.id }, { transaction });
      }
    });

    if (added.length || removed.length) await PermissionService.invalidateServerMember(serverId, userId);
    return { added, removed };
  }
}
