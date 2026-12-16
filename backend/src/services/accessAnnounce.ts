import database from "../../models";
const { ServerRole, ServerMember, ServerMemberRole } = database;

import {
  IServerRole,
  ServerMemberRolesUpdatedEvent,
  ServerRolesUpdatedEvent,
  SocketEventType,
  UserPermissionsChangedEvent,
} from "@refract-chat/sdk";
import SocketService from "./socket";
import ServerService from "./server";
import ServerRoleService from "./serverRole";

/** the role fields member lists carry, as the server list (ServerService.listByUser) gives them */
const MEMBER_ROLE_ATTRIBUTES = [
  "id",
  "name",
  "color",
  "position",
  "serverPermissionMask",
  "defaultChannelPermissionMask",
  "systemKey",
];

/**
 * Tells clients what a change to roles or access changed, each part by the
 * event that owns it (see the SDK's role and permission events), so no change
 * makes every member read the server list, roles and channels again.
 *
 * The channel lists themselves go with ChannelService.emitServerChannelsUpdated,
 * which callers send first.
 */
export default class AccessAnnounceService {
  /** a role was created, edited, deleted or moved: every member gets the whole list, which is small */
  static async rolesChanged(serverId: number) {
    const roles = await ServerRoleService.list(serverId);
    const event: ServerRolesUpdatedEvent = { serverId, roles: roles.map(ServerRoleService.transformToResponse) };
    await SocketService.emitToServer(serverId, SocketEventType.SERVER_ROLES_UPDATED, event);
  }

  /** these members were given or lost roles: every member gets their roles as they now stand */
  static async memberRolesChanged(serverId: number, userIds: number[]) {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return;
    const rows = await ServerMemberRole.findAll({
      where: { serverId, userId: ids },
      attributes: ["userId", "roleId"],
      include: [{ model: ServerRole, as: "role", attributes: MEMBER_ROLE_ATTRIBUTES }],
    });
    const byUser = new Map<number, IServerRole[]>(ids.map((userId) => [userId, []]));
    rows.forEach((row) => {
      if (row.role) byUser.get(row.userId)?.push(row.role.toJSON());
    });
    const event: ServerMemberRolesUpdatedEvent = {
      serverId,
      members: [...byUser].map(([userId, roles]) => ({ userId, roles })),
    };
    await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_ROLES_UPDATED, event);
  }

  /**
   * These members' access may have changed (null: everyone's). Each one
   * connected is told whether the server still shows for them. Their channels
   * and masks came with their channel list.
   */
  static async accessChanged(serverId: number, userIds: number[] | null) {
    const ids =
      userIds ??
      (await ServerMember.findAll({ where: { serverId }, attributes: ["userId"] })).map((member) => member.userId);
    const connected = await SocketService.getConnectedUserIds(ids);
    for (const userId of connected) {
      const event: UserPermissionsChangedEvent = {
        serverId,
        visible: await ServerService.isVisibleTo(serverId, userId),
      };
      await SocketService.emitToUser(userId, SocketEventType.USER_PERMISSIONS_CHANGED, event);
    }
  }
}
