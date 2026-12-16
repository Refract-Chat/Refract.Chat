import database from "../../models";
const { ChannelServerRole } = database;

import RoleOverrideService from "./roleOverride";

/**
 * service for managing channel-specific permission overrides on roles.
 * it exists so controllers don't have to talk directly to the models.
 */
export default class ChannelRoleService {
  /**
   * create or update an override entry.
   * `allowMask` and `denyMask` should already be bitmasks.
   *
   * On a channel that is not private, an override that allows and denies
   * nothing has no effect, so its row is removed. On a private channel the row
   * is also the role's place on the access list, and stays.
   */
  static async setOverride(
    serverId: number,
    channelId: number,
    roleId: number,
    allowMask: bigint,
    denyMask: bigint,
    channelIsPrivate = false,
  ) {
    return RoleOverrideService.set(
      ChannelServerRole,
      { serverId, channelId },
      roleId,
      allowMask,
      denyMask,
      channelIsPrivate,
    );
  }

  /** every role's override for a channel; on a private channel, also its access list */
  static async listOverrides(channelId: number) {
    return RoleOverrideService.list(ChannelServerRole, { channelId });
  }

  /**
   * fetch override for inspection (may return null)
   */
  static async getOverride(serverId: number, channelId: number, roleId: number) {
    return ChannelServerRole.findOne({ where: { serverId, channelId, roleId } });
  }
}
