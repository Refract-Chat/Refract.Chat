import { Op } from "sequelize";
import {
  IBadge,
  IBadgeAwardedEvent,
  IBadgeHolder,
  IBadgeInput,
  IOwnBadge,
  IProfileBadge,
  INSTANCE_BADGE_SCOPE,
  MAX_BADGE_DESCRIPTION_LENGTH,
  MAX_BADGE_NAME_LENGTH,
  MAX_BADGE_REASON_LENGTH,
  MAX_BADGES_PER_SCOPE,
  MediaType,
  PROFILE_COLOR_PATTERN,
  SocketEventType,
  hasServerPermission,
  normalizeBadgeRule,
} from "@refract-chat/sdk";

import database from "../../models";
import { ApplicationError } from "../lib/applicationError";
import { transformMediaObject } from "../lib/media";
import { cleanProfileText } from "../lib/profileText";
import { cleanLabelEmoji } from "../lib/emoji";
import { MEDIA_ATTRIBUTES, USER_PUBLIC_ATTRIBUTES, userMediaIncludes } from "../lib/userAttributes";
import AuditLogService from "./auditLog";
import AutoBadgeService, { readBadgeRule } from "./autoBadge";
import MediaService from "./media";
import PermissionService from "./permission";
import SocketService from "./socket";
import UserService from "./user";

const { Badge, UserBadge, User, Media, Server, ServerMember } = database;

const invalid = (message: string) => new ApplicationError("invalid_parameters", message);

const badgeInclude = { model: Media, as: "iconMedia", attributes: MEDIA_ATTRIBUTES };

export interface IBadgeActor {
  id: number;
  instanceRole?: string | null;
}

/**
 * Badges and who holds them.
 *
 * Instance badges (`serverId` 0) are made and given out by instance admins
 * and show on profiles everywhere. A server's badges are made and given out
 * by its members with `manage_badges` (which `server_admin` and ownership
 * imply), can only go to its members, and show only to people who share the
 * server with the holder. Holders can hide any badge from their profile.
 *
 * Holding a server's badge outlives leaving it: the badge stops showing, since
 * nobody left shares the server with them through it, and shows again if they
 * rejoin. Deleting the server deletes its badges.
 *
 * Instance badges can also be given out by a rule (see AutoBadgeService).
 * Every newly given badge, by hand or by rule, is announced to its holder with
 * BADGE_AWARDED and stays unseen until a client has shown it to them.
 */
export default class BadgeService {
  static transform(badge: any, holderCount = 0): IBadge {
    const plain = badge.toJSON ? badge.toJSON() : badge;
    return {
      id: plain.id,
      serverId: plain.serverId,
      name: plain.name,
      description: plain.description ?? null,
      icon: plain.iconMedia ? transformMediaObject(plain.iconMedia) : null,
      emoji: plain.emoji ?? null,
      color: plain.color ?? null,
      createdBy: plain.creator ? UserService.transformToMinimal(plain.creator) : null,
      holderCount,
      autoAssign: !!plain.autoAssign,
      autoRule: readBadgeRule(plain.autoRule),
      createdAt: plain.createdAt,
      updatedAt: plain.updatedAt,
    };
  }

  private static toProfileBadge(row: any, serverNames: Map<number, string>): IProfileBadge {
    const badge = row.badge;
    return {
      badgeId: badge.id,
      serverId: badge.serverId,
      serverName: badge.serverId === INSTANCE_BADGE_SCOPE ? null : (serverNames.get(badge.serverId) ?? null),
      name: badge.name,
      description: badge.description ?? null,
      icon: badge.iconMedia ? transformMediaObject(badge.iconMedia) : null,
      emoji: badge.emoji ?? null,
      color: badge.color ?? null,
      reason: row.reason ?? null,
      assignedAt: row.createdAt,
    };
  }

  static async get(badgeId: number) {
    return Badge.findByPk(badgeId, { include: [badgeInclude] });
  }

  /** instance badges need an instance admin; a server's need `manage_badges` there, or an instance admin */
  static async canManage(serverId: number, actor: IBadgeActor): Promise<boolean> {
    const instanceAdmin = actor.instanceRole === "ADMIN";
    if (serverId === INSTANCE_BADGE_SCOPE) return instanceAdmin;
    if (instanceAdmin) return true;
    const permissions = await PermissionService.getUserServerPermissions(serverId, actor.id);
    return hasServerPermission(permissions, "manage_badges");
  }

  static async list(serverId: number): Promise<IBadge[]> {
    const badges = await Badge.findAll({
      where: { serverId },
      include: [badgeInclude, { model: User, as: "creator", attributes: USER_PUBLIC_ATTRIBUTES }],
      order: [["name", "ASC"]],
    });
    const counts = await this.holderCounts(badges.map((badge) => badge.id));
    return badges.map((badge) => this.transform(badge, counts.get(badge.id) ?? 0));
  }

  private static async holderCounts(badgeIds: number[]): Promise<Map<number, number>> {
    if (badgeIds.length === 0) return new Map();
    const rows = await UserBadge.findAll({
      where: { badgeId: { [Op.in]: badgeIds } },
      attributes: ["badgeId", [database.sequelize.fn("COUNT", database.sequelize.col("id")), "count"]],
      group: ["badgeId"],
      raw: true,
    });
    return new Map(rows.map((row: any) => [row.badgeId, Number(row.count)]));
  }

  /** check a create or update, returning the columns to write */
  private static async validate(
    input: IBadgeInput,
    serverId: number,
    actorId: number,
    existing: any | null,
  ): Promise<Record<string, unknown>> {
    if (!input || typeof input !== "object") throw invalid("Send the badge's details.");
    const values: Record<string, unknown> = {};

    if (input.name !== undefined || !existing) {
      const name = cleanProfileText(input.name ?? null, "Badge name", MAX_BADGE_NAME_LENGTH);
      if (!name) throw invalid("Give the badge a name.");
      const taken = await Badge.findAll({ where: { serverId }, attributes: ["id", "name"] });
      if (taken.some((badge) => badge.id !== existing?.id && badge.name.toLowerCase() === name.toLowerCase())) {
        throw invalid(`There is already a badge called "${name}" here.`);
      }
      values.name = name;
    }
    if (input.description !== undefined) {
      values.description = cleanProfileText(input.description, "Description", MAX_BADGE_DESCRIPTION_LENGTH);
    }
    if (input.emoji !== undefined) {
      values.emoji = cleanLabelEmoji(input.emoji, "badge");
    }
    if (input.color !== undefined) {
      if (input.color !== null && (typeof input.color !== "string" || !PROFILE_COLOR_PATTERN.test(input.color))) {
        throw invalid("The badge colour must look like #f1c40f.");
      }
      values.color = input.color?.toLowerCase() ?? null;
    }
    if (input.icon !== undefined) {
      if (input.icon === null) {
        values.icon = null;
      } else {
        const iconId = Number(input.icon);
        const media = Number.isSafeInteger(iconId)
          ? await MediaService.getOwnedMediaById(iconId, actorId, MediaType.BADGE_ICON, "pending")
          : null;
        if (!media) throw invalid("Upload the badge's picture again; that one is not available.");
        values.icon = media.id;
      }
    }

    // auto-assign: instance badges only, and never switched on without a rule to follow
    if (serverId !== INSTANCE_BADGE_SCOPE && (input.autoAssign === true || (input.autoRule ?? null) !== null)) {
      throw invalid("Only instance badges can be given out automatically.");
    }
    if (input.autoRule !== undefined) {
      if (input.autoRule === null) {
        values.autoRule = null;
      } else {
        const result = normalizeBadgeRule(input.autoRule);
        if (!result.ok) throw invalid(result.message);
        values.autoRule = result.rule;
      }
    }
    if (input.autoAssign !== undefined) {
      if (typeof input.autoAssign !== "boolean") throw invalid("autoAssign must be true or false.");
      values.autoAssign = input.autoAssign;
    }
    const rule = values.autoRule !== undefined ? values.autoRule : readBadgeRule(existing?.autoRule);
    const autoAssign = values.autoAssign !== undefined ? values.autoAssign : !!existing?.autoAssign;
    if (autoAssign && !rule) throw invalid("Build a rule before switching auto-assign on.");

    return values;
  }

  static async create(serverId: number, input: IBadgeInput, actorId: number): Promise<IBadge> {
    const count = await Badge.count({ where: { serverId } });
    if (count >= MAX_BADGES_PER_SCOPE) {
      throw invalid(`There can be at most ${MAX_BADGES_PER_SCOPE} badges here. Delete one you no longer use.`);
    }
    const values = await this.validate(input, serverId, actorId, null);
    const badge = await database.sequelize.transaction(async (transaction: any) => {
      if (
        serverId !== INSTANCE_BADGE_SCOPE &&
        !(await Server.findByPk(serverId, { transaction, lock: transaction.LOCK.UPDATE }))
      )
        throw new ApplicationError("server_not_found", "That server no longer exists.", 404);
      const created = await Badge.create({ ...values, serverId, createdBy: actorId }, { transaction });
      if (values.icon) await MediaService.markMedia([values.icon as number], "linked", transaction);
      return created;
    });
    if (serverId !== INSTANCE_BADGE_SCOPE) {
      await AuditLogService.record(serverId, actorId, "badge_create", {
        type: "badge",
        id: badge.id,
        name: badge.name,
      });
    }
    if (values.autoAssign) AutoBadgeService.ruleChanged(badge.id);
    return (await this.list(serverId)).find((item) => item.id === badge.id)!;
  }

  static async update(badge: any, input: IBadgeInput, actorId: number): Promise<IBadge> {
    const values = await this.validate(input, badge.serverId, actorId, badge);
    await database.sequelize.transaction(async (transaction: any) => {
      if (
        badge.serverId !== INSTANCE_BADGE_SCOPE &&
        !(await Server.findByPk(badge.serverId, { transaction, lock: transaction.LOCK.UPDATE }))
      )
        throw new ApplicationError("server_not_found", "That server no longer exists.", 404);
      badge = await Badge.findByPk(badge.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!badge) throw invalid("That badge no longer exists.");
      const previousIcon = badge.icon;
      await badge.update(values, { transaction });
      if (values.icon !== undefined && values.icon !== previousIcon) {
        if (values.icon) await MediaService.markMedia([values.icon as number], "linked", transaction);
        if (previousIcon) await MediaService.markMedia([previousIcon], "removed", transaction);
      }
    });
    if (badge.serverId !== INSTANCE_BADGE_SCOPE) {
      await AuditLogService.record(
        badge.serverId,
        actorId,
        "badge_update",
        { type: "badge", id: badge.id, name: badge.name },
        { changed: Object.keys(values) },
      );
    }
    await this.notifyBadgeChanged(badge.id, badge.serverId, false);
    if (values.autoAssign !== undefined || values.autoRule !== undefined) {
      // switched on, or its rule changed while on: give it to everyone who already qualifies
      if (badge.autoAssign) AutoBadgeService.ruleChanged(badge.id);
      else AutoBadgeService.invalidate();
    }
    return (await this.list(badge.serverId)).find((item) => item.id === badge.id)!;
  }

  /** delete a badge, taking it off everyone who held it */
  static async delete(badge: any, actorId: number): Promise<void> {
    const holders = await UserBadge.findAll({ where: { badgeId: badge.id }, attributes: ["userId"] });
    await database.sequelize.transaction(async (transaction: any) => {
      await UserBadge.destroy({ where: { badgeId: badge.id }, transaction });
      await Badge.destroy({ where: { id: badge.id }, transaction });
      if (badge.icon) await MediaService.markMedia([badge.icon], "removed", transaction);
    });
    if (badge.autoAssign) AutoBadgeService.invalidate();
    if (badge.serverId !== INSTANCE_BADGE_SCOPE) {
      await AuditLogService.record(badge.serverId, actorId, "badge_delete", {
        type: "badge",
        id: badge.id,
        name: badge.name,
      });
    }
    await this.notifyBadgeChanged(badge.id, badge.serverId, true);
    await Promise.all(holders.map((holder) => this.notifyHolderChanged(holder.userId)));
  }

  static async listHolders(badgeId: number): Promise<IBadgeHolder[]> {
    const rows = await UserBadge.findAll({
      where: { badgeId },
      include: [
        { model: User, as: "user", attributes: USER_PUBLIC_ATTRIBUTES, include: userMediaIncludes(Media) },
        { model: User, as: "assigner", attributes: USER_PUBLIC_ATTRIBUTES },
      ],
      order: [["createdAt", "DESC"]],
    });
    return rows.filter((row) => row.user).map((row) => this.toHolder(row));
  }

  private static toHolder(row: any): IBadgeHolder {
    return {
      badgeId: row.badgeId,
      user: UserService.transformToMinimal(row.user)!,
      assignedBy: row.assigner ? UserService.transformToMinimal(row.assigner) : null,
      reason: row.reason ?? null,
      hidden: !!row.hidden,
      auto: !!row.auto,
      assignedAt: row.createdAt,
    };
  }

  /**
   * Give someone a badge, or change the reason on one they already hold.
   * A server's badge can only go to its members.
   */
  static async assign(badge: any, userId: number, actorId: number, reason: unknown): Promise<IBadgeHolder> {
    const user = await User.findByPk(userId, { attributes: ["id", "username"] });
    if (!user) throw new ApplicationError("user_not_found", "That user doesn't exist.", 404);
    if (badge.serverId !== INSTANCE_BADGE_SCOPE) {
      const member = await ServerMember.findOne({ where: { serverId: badge.serverId, userId }, attributes: ["id"] });
      if (!member) throw invalid("Only members of this server can be given its badges.");
    }
    const cleanReason =
      reason === undefined || reason === null ? null : cleanProfileText(reason, "Reason", MAX_BADGE_REASON_LENGTH);

    const existing = await UserBadge.findOne({ where: { badgeId: badge.id, userId } });
    if (existing) {
      await existing.update({ reason: cleanReason });
    } else {
      await UserBadge.create({
        badgeId: badge.id,
        userId,
        serverId: badge.serverId,
        assignedBy: actorId,
        reason: cleanReason,
      });
    }
    if (badge.serverId !== INSTANCE_BADGE_SCOPE && !existing) {
      await AuditLogService.record(
        badge.serverId,
        actorId,
        "badge_assign",
        { type: "user", id: userId, name: user.username },
        { badge: badge.name, badgeId: badge.id },
      );
    }
    if (existing) await this.notifyHolderChanged(userId);
    else await this.announceAward(userId, badge.id);
    const [holder] = (await this.listHolders(badge.id)).filter((item) => item.user.id === userId);
    return holder;
  }

  static async unassign(badge: any, userId: number, actorId: number): Promise<boolean> {
    const removed = await UserBadge.destroy({ where: { badgeId: badge.id, userId } });
    if (removed === 0) return false;
    if (badge.serverId !== INSTANCE_BADGE_SCOPE) {
      const user = await User.findByPk(userId, { attributes: ["id", "username"] });
      await AuditLogService.record(
        badge.serverId,
        actorId,
        "badge_unassign",
        { type: "user", id: userId, name: user?.username ?? `#${userId}` },
        { badge: badge.name, badgeId: badge.id },
      );
    }
    await this.notifyHolderChanged(userId);
    return true;
  }

  /** the servers among `serverIds` that every one of `userIds` is a member of */
  private static async sharedServers(serverIds: number[], userIds: number[]): Promise<Set<number>> {
    if (serverIds.length === 0) return new Set();
    const people = [...new Set(userIds)];
    const memberships = await ServerMember.findAll({
      where: { serverId: { [Op.in]: serverIds }, userId: { [Op.in]: people } },
      attributes: ["serverId", "userId"],
    });
    const counts = new Map<number, number>();
    memberships.forEach((membership) => counts.set(membership.serverId, (counts.get(membership.serverId) ?? 0) + 1));
    return new Set([...counts].filter(([, count]) => count === people.length).map(([serverId]) => serverId));
  }

  private static async serverNames(serverIds: number[]): Promise<Map<number, string>> {
    if (serverIds.length === 0) return new Map();
    const servers = await Server.findAll({ where: { id: { [Op.in]: serverIds } }, attributes: ["id", "name"] });
    return new Map(servers.map((server) => [server.id, server.name]));
  }

  /** held badges with their definitions, instance badges first, oldest first within each */
  private static async heldBy(userId: number, includeHidden: boolean) {
    return UserBadge.findAll({
      where: { userId, ...(includeHidden ? {} : { hidden: false }) },
      include: [{ model: Badge, as: "badge", required: true, include: [badgeInclude] }],
      order: [
        ["serverId", "ASC"],
        ["createdAt", "ASC"],
      ],
    });
  }

  /** the badges on someone's profile that `viewerId` may see */
  static async listForProfile(viewerId: number, targetId: number): Promise<IProfileBadge[]> {
    const rows = await this.heldBy(targetId, false);
    const serverIds = [...new Set<number>(rows.map((row) => Number(row.serverId)))].filter(
      (id) => id !== INSTANCE_BADGE_SCOPE,
    );
    const shared = await this.sharedServers(serverIds, [viewerId, targetId]);
    const visible = rows.filter((row) => row.serverId === INSTANCE_BADGE_SCOPE || shared.has(row.serverId));
    const names = await this.serverNames([...shared]);
    return visible.map((row) => this.toProfileBadge(row, names));
  }

  /** every badge someone holds that could show, hidden ones included, for their own settings */
  static async listOwn(userId: number): Promise<IOwnBadge[]> {
    const rows = await this.heldBy(userId, true);
    const serverIds = [...new Set<number>(rows.map((row) => Number(row.serverId)))].filter(
      (id) => id !== INSTANCE_BADGE_SCOPE,
    );
    const memberOf = await this.sharedServers(serverIds, [userId]);
    const names = await this.serverNames([...memberOf]);
    return rows
      .filter((row) => row.serverId === INSTANCE_BADGE_SCOPE || memberOf.has(row.serverId))
      .map((row) => ({
        ...this.toProfileBadge(row, names),
        hidden: !!row.hidden,
        auto: !!row.auto,
        seen: row.seenAt !== null && row.seenAt !== undefined,
      }));
  }

  /** the "badge unlocked" popup has been shown for these; returns how many were newly marked */
  static async markSeen(userId: number, badgeIds: number[]): Promise<number> {
    if (badgeIds.length === 0) return 0;
    const [count] = await UserBadge.update(
      { seenAt: new Date() },
      { where: { userId, badgeId: { [Op.in]: badgeIds }, seenAt: null } },
    );
    return count;
  }

  /** tell someone they were just given a badge, and everyone showing their profile that it changed */
  static async announceAward(userId: number, badgeId: number): Promise<void> {
    await this.notifyHolderChanged(userId);
    try {
      const badge = (await this.listOwn(userId)).find((item) => item.badgeId === badgeId);
      if (!badge) return;
      const event: IBadgeAwardedEvent = { badge };
      await SocketService.emitToUser(userId, SocketEventType.BADGE_AWARDED, event);
    } catch (error) {
      console.error("failed to announce a badge award", error);
    }
  }

  static async setHidden(userId: number, badgeId: number, hidden: boolean): Promise<IOwnBadge | null> {
    const row = await UserBadge.findOne({ where: { userId, badgeId } });
    if (!row) return null;
    await row.update({ hidden });
    await this.notifyHolderChanged(userId);
    return (await this.listOwn(userId)).find((badge) => badge.badgeId === badgeId) ?? null;
  }

  /** Delete a server's badges and awards, returning picture IDs for its media cleanup. */
  static async deleteForServer(serverId: number, transaction: any): Promise<number[]> {
    if (serverId === INSTANCE_BADGE_SCOPE) throw new Error("refusing to delete instance badges as a server's");
    const badges = await Badge.findAll({ where: { serverId }, attributes: ["id", "icon"], transaction });
    await UserBadge.destroy({ where: { serverId }, transaction });
    await Badge.destroy({ where: { serverId }, transaction });
    return badges.map((badge) => badge.icon).filter((id): id is number => !!id);
  }

  /** tell everyone who might be showing this person's profile that its badges changed */
  static async notifyHolderChanged(userId: number): Promise<void> {
    try {
      await SocketService.emitToUser(userId, SocketEventType.USER_BADGES_CHANGED, { userId });
      await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_BADGES_CHANGED, { userId });
    } catch (error) {
      console.error("failed to announce a badge change", error);
    }
  }

  /** a badge's definition changed: its server's members, or everyone for an instance badge */
  static async notifyBadgeChanged(badgeId: number, serverId: number, deleted: boolean): Promise<void> {
    const payload = { badgeId, serverId, deleted };
    try {
      if (serverId === INSTANCE_BADGE_SCOPE) SocketService.emitToEveryone(SocketEventType.BADGE_UPDATED, payload);
      else await SocketService.emitToServer(serverId, SocketEventType.BADGE_UPDATED, payload);
    } catch (error) {
      console.error("failed to announce a badge update", error);
    }
  }
}
