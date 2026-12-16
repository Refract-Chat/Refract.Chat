import { Op } from "sequelize";
import {
  AUDIT_LOG_ACTIONS,
  channelPermissions,
  serverPermissions,
  type AuditLogAction,
  type AuditLogTargetType,
  type IAuditLogEntry,
} from "@refract-chat/sdk";

import database from "../../models";
import { USER_PUBLIC_ATTRIBUTES } from "../lib/userAttributes";
import { appLogger } from "../middleware/logging";
import UserService from "./user";

const { ServerAuditLog, User, Media } = database;

export interface IAuditTarget {
  type: AuditLogTargetType;
  id?: number | null;
  name?: string | null;
}

export const AUDIT_LOG_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

const parseDetails = (value: unknown): Record<string, unknown> | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value as Record<string, unknown>;
};

/**
 * Who did what in a server: bans, role and channel changes, and the like.
 *
 * Recording never fails the action it records. An entry that cannot be
 * written is logged and dropped, since refusing a ban because the audit log
 * is unavailable would be the worse outcome.
 */
export default class AuditLogService {
  static async record(
    serverId: number,
    actorId: number | null,
    action: AuditLogAction,
    target?: IAuditTarget | null,
    details?: Record<string, unknown> | null,
  ): Promise<void> {
    try {
      await ServerAuditLog.create({
        serverId,
        actorId,
        action,
        targetType: target?.type ?? null,
        targetId: target?.id ?? null,
        targetName: target?.name ? String(target.name).slice(0, 128) : null,
        details: details && Object.keys(details).length > 0 ? details : null,
      });
    } catch (error) {
      appLogger.warn("failed to write audit log entry", { serverId, action, error: String(error) });
    }
  }

  /**
   * Entries newest first, `limit` at a time. `before` is the last id of the
   * page before, so a page does not shift when new entries arrive meanwhile.
   */
  static async list(
    serverId: number,
    options: { before?: number; limit?: number; action?: string; actorId?: number } = {},
  ): Promise<{ entries: IAuditLogEntry[]; hasMore: boolean }> {
    const limit = Math.min(Math.max(options.limit ?? AUDIT_LOG_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    const where: Record<string | symbol, unknown> = { serverId };
    if (options.before) where.id = { [Op.lt]: options.before };
    if (options.action && (AUDIT_LOG_ACTIONS as readonly string[]).includes(options.action)) {
      where.action = options.action;
    }
    if (options.actorId) where.actorId = options.actorId;

    const rows = await ServerAuditLog.findAll({
      where,
      include: [
        {
          model: User,
          as: "actor",
          attributes: USER_PUBLIC_ATTRIBUTES,
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
      ],
      order: [["id", "DESC"]],
      // one more than asked for says whether there is another page
      limit: limit + 1,
    });

    const entries = rows.slice(0, limit).map((row): IAuditLogEntry => ({
      id: row.id,
      serverId: row.serverId,
      action: row.action,
      actor: UserService.transformToMinimal(row.actor),
      targetType: row.targetType ?? null,
      targetId: row.targetId ?? null,
      targetName: row.targetName ?? null,
      details: parseDetails(row.details),
      createdAt: new Date(row.createdAt).toISOString(),
    }));
    return { entries, hasMore: rows.length > limit };
  }

  /** a user's name for an entry, or null when the account is gone */
  static async userName(userId: number): Promise<string | null> {
    const user = await User.findByPk(userId, { attributes: ["id", "username"] });
    return user?.username ?? null;
  }

  /** usernames by id, for entries naming several people */
  static async userNames(userIds: number[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const users = await User.findAll({ where: { id: userIds }, attributes: ["id", "username"] });
    return users.map((user) => user.username);
  }

  /** the permission names in a mask, for an entry to list */
  static permissionNames(mask: bigint, scope: "server" | "channel"): string[] {
    const table = scope === "server" ? serverPermissions : channelPermissions;
    return Object.entries(table)
      .filter(([, bit]) => (mask & bit) === bit)
      .map(([name]) => name);
  }

  /** which permissions a change added and took away, across both masks */
  static permissionChanges(before: { server: bigint; channel: bigint }, after: { server: bigint; channel: bigint }) {
    const added = [
      ...this.permissionNames(after.server & ~before.server, "server"),
      ...this.permissionNames(after.channel & ~before.channel, "channel"),
    ];
    const removed = [
      ...this.permissionNames(before.server & ~after.server, "server"),
      ...this.permissionNames(before.channel & ~after.channel, "channel"),
    ];
    return {
      ...(added.length ? { permissionsAdded: added } : {}),
      ...(removed.length ? { permissionsRemoved: removed } : {}),
    };
  }

  /** the log goes with its server */
  static async deleteForServer(serverId: number, transaction?: any) {
    await ServerAuditLog.destroy({ where: { serverId }, transaction });
  }
}
