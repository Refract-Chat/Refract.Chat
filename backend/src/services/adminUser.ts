import { col, fn, Op, Transaction } from "sequelize";
import {
  FriendshipStatus,
  IAdminUser,
  IAdminUserDetailsResponse,
  IAdminUserSummary,
  IUserInstanceRole,
  REMOTE_USER_INSTANCE_ROLES,
  USER_INSTANCE_ROLES,
  SocketEventType,
  guidInstance,
} from "@refract-chat/sdk";
import database from "../../models";
import { ApplicationError } from "../lib/applicationError";
import { runTransaction } from "../lib/transaction";
import { toEpochMs } from "../lib/utils";
import UserService from "./user";
import TokenService, { SessionRevocationOutcome } from "./token";
import SocketService from "./socket";

export default class AdminUserService {
  static userIds(value: unknown): number[] {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.length > 100 ||
      value.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
      new Set(value).size !== value.length
    ) {
      throw new ApplicationError("invalid_parameters", "Select between 1 and 100 different users.");
    }
    return value;
  }

  /** Rows per user for one grouped count, keyed by the user id column. */
  private static async countByUser(model: any, key: string, where?: object): Promise<Map<number, number>> {
    const rows = await model.findAll({
      attributes: [key, [fn("COUNT", col("id")), "count"]],
      where,
      group: [key],
      raw: true,
    });
    return new Map(rows.map((row: any) => [row[key], Number(row.count)]));
  }

  /** a ban counts until it runs out; no end date is permanent */
  private static activeBans() {
    return { [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: new Date() } }] };
  }

  /**
   * Every account with the counts admins sort and filter on. When someone was
   * last seen comes from the addresses they connected from, which only instance
   * admins may see, so moderators get no `lastSeenAt` at all.
   */
  static async listUsers(includeActivity: boolean): Promise<IAdminUserSummary[]> {
    const { ServerMember, ServerBan, Friendship, UserIpAddress } = database;
    const [users, servers, bans, blockedBy, seen] = await Promise.all([
      UserService.getList(),
      this.countByUser(ServerMember, "userId"),
      this.countByUser(ServerBan, "userId", this.activeBans()),
      // a block is a friendship row held by the blocker, naming the blocked person as its recipient
      this.countByUser(Friendship, "recipientId", { status: FriendshipStatus.BLOCKED }),
      includeActivity
        ? UserIpAddress.findAll({
            attributes: ["userId", [fn("MAX", col("lastSeenAt")), "lastSeenAt"]],
            group: ["userId"],
            raw: true,
          })
        : [],
    ]);
    const lastSeen = new Map<number, number | null>(seen.map((row: any) => [row.userId, toEpochMs(row.lastSeenAt)]));
    return users.map((user) => ({
      ...user,
      serverCount: servers.get(user.id) ?? 0,
      banCount: bans.get(user.id) ?? 0,
      blockedByCount: blockedBy.get(user.id) ?? 0,
      ...(includeActivity ? { lastSeenAt: lastSeen.get(user.id) ?? null } : {}),
    }));
  }

  /** The servers an account belongs to and the bans on it that are still in force. */
  static async getDetails(userId: number): Promise<Pick<IAdminUserDetailsResponse, "memberships" | "bans">> {
    const { User, Server, ServerMember, ServerMemberRole, ServerRole, ServerBan } = database;
    if (!(await User.findByPk(userId, { attributes: ["id"] }))) {
      throw new ApplicationError("user_not_found", "That user no longer exists.", 404);
    }
    const [members, bans] = await Promise.all([
      ServerMember.findAll({
        where: { userId },
        include: [
          { model: Server, as: "server", attributes: ["id", "guid", "name", "createdBy", "instanceId"] },
          {
            model: ServerMemberRole,
            as: "roles",
            required: false,
            include: [{ model: ServerRole, as: "role", attributes: ["name", "position"] }],
          },
        ],
        order: [["createdAt", "ASC"]],
      }),
      ServerBan.findAll({
        where: { [Op.and]: [{ userId }, this.activeBans()] },
        include: [
          { model: Server, as: "server", attributes: ["id", "name"] },
          { model: User, as: "banner", attributes: ["username"] },
        ],
        order: [["createdAt", "DESC"]],
      }),
    ]);
    const now = Date.now();
    return {
      memberships: members.map((member: any) => {
        const timeoutUntil = toEpochMs(member.timeoutUntil);
        return {
          serverId: member.serverId,
          serverName: member.server?.name ?? "Unknown server",
          instance: member.server?.instanceId ? guidInstance(member.server.guid) : null,
          isOwner: member.server?.createdBy === userId,
          nickname: member.nickname ?? null,
          // lower position is more authority
          roles: (member.roles ?? [])
            .map((assigned: any) => assigned.role)
            .filter(Boolean)
            .sort((a: any, b: any) => a.position - b.position)
            .map((role: any) => role.name),
          joinedAt: toEpochMs(member.createdAt) as number,
          timeoutUntil: timeoutUntil !== null && timeoutUntil > now ? timeoutUntil : null,
        };
      }),
      bans: bans.map((ban: any) => ({
        serverId: ban.serverId,
        serverName: ban.server?.name ?? "Unknown server",
        reason: ban.reason ?? null,
        bannedByUsername: ban.banner?.username ?? null,
        createdAt: toEpochMs(ban.createdAt) as number,
        expiresAt: toEpochMs(ban.expiresAt),
      })),
    };
  }

  /** Every admin mutation takes the same ordered locks, including the actor and all current admins. */
  private static async lockUsers(actorId: number, userIds: number[], transaction: Transaction, adminOnly = false) {
    const rows = await database.User.findAll({
      where: { [Op.or]: [{ instanceRole: "ADMIN" }, { id: [actorId, ...userIds] }] },
      order: [["id", "ASC"]],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const actor = rows.find((user) => user.id === actorId);
    if (!actor || (actor.instanceRole !== "ADMIN" && (adminOnly || actor.instanceRole !== "MOD"))) {
      throw new ApplicationError("insufficient_permissions", "You no longer have permission to manage users.", 403);
    }
    const targets = userIds.map((id) => rows.find((user) => user.id === id));
    if (targets.some((user) => !user))
      throw new ApplicationError("not_found", "One or more users no longer exist.", 404);
    return { actor, targets, admins: rows.filter((user) => user.instanceRole === "ADMIN") };
  }

  private static checkRevocations(outcomes: SessionRevocationOutcome[]) {
    if (outcomes.some((outcome) => outcome.voiceDisconnectPending)) {
      throw new ApplicationError(
        "internal_server_error",
        "The accounts were updated and sign-in sessions revoked, but voice disconnection is still pending and will be retried automatically. Refresh the user list before retrying.",
        503,
      );
    }
  }

  static async updateRoles(actorId: number, rawIds: unknown, newRole: IUserInstanceRole): Promise<IAdminUser[]> {
    const userIds = this.userIds(rawIds);
    if (!USER_INSTANCE_ROLES.includes(newRole))
      throw new ApplicationError("invalid_parameters", "Choose a valid instance role.");
    const outcomes: SessionRevocationOutcome[] = [];
    const users = await runTransaction(async (transaction) => {
      const { actor, targets, admins } = await this.lockUsers(actorId, userIds, transaction);
      if (
        actor.instanceRole === "MOD" &&
        (newRole === "ADMIN" || targets.some((user) => user.instanceRole === "ADMIN"))
      ) {
        throw new ApplicationError("insufficient_permissions", "Moderators cannot assign or edit admin roles.", 403);
      }
      if (newRole !== "ADMIN" && admins.every((user) => userIds.includes(user.id))) {
        throw new ApplicationError("invalid_parameters", "Keep at least one instance administrator.");
      }
      if (!REMOTE_USER_INSTANCE_ROLES.includes(newRole) && targets.some((user) => user.instanceId)) {
        throw new ApplicationError(
          "invalid_parameters",
          "People from other instances can only be allowed or denied here; their instance manages their account.",
        );
      }
      const updated: IAdminUser[] = [];
      for (const target of targets) {
        await target.update({ instanceRole: newRole }, { transaction });
        if (newRole === "NEW" || newRole === "DENIED") {
          outcomes.push(await TokenService.revokeSessionsForUser(target.id, transaction));
        }
        const user = await UserService.getUserWithStandardFields(target.id, transaction);
        updated.push({ ...user, instanceRole: newRole });
      }
      return updated;
    });
    for (const user of users) {
      await SocketService.emitToUser(user.id, SocketEventType.USER_UPDATE, { user });
    }
    this.checkRevocations(outcomes);
    return users;
  }

  static async deleteUsers(actorId: number, rawIds: unknown): Promise<number[]> {
    const userIds = this.userIds(rawIds);
    if (userIds.includes(actorId))
      throw new ApplicationError("invalid_parameters", "You cannot delete your own account from instance admin.");
    const outcomes: SessionRevocationOutcome[] = [];
    await runTransaction(async (transaction) => {
      await this.lockUsers(actorId, userIds, transaction, true);
      // Preflight every target before deleting any account.
      await UserService.assertAccountsCanBeDeleted(userIds, transaction);
      for (const userId of userIds) {
        outcomes.push(await UserService.deleteUserAccountInTransaction(userId, transaction));
      }
    });
    this.checkRevocations(outcomes);
    return userIds;
  }
}
