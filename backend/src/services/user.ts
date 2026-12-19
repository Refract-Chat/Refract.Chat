import { Op, Transaction, UniqueConstraintError, col, fn, where as sqlWhere } from "sequelize";

import { methodViews } from "./auth/methods";

import {
  API_ERROR_MESSAGES,
  FriendshipStatus,
  USER_STATUSES,
  IUserInstanceRole,
  REMOTE_USER_INSTANCE_ROLES,
  USER_INSTANCE_ROLES,
  MAX_STATUS_MESSAGE_LENGTH,
  USERNAME_MAX_LENGTH,
  guidInstance,
  parseMobilePlatform,
} from "@refract-chat/sdk";
import { SocketEventType } from "@refract-chat/sdk";
import {
  IMedia,
  IUserSimple,
  IUserFull,
  IUserOwn,
  IUserStatus,
  IUserStatusUpdate,
  IAdminUser,
} from "@refract-chat/sdk";

import database from "../../models";
const { User, UserAuthMethod, Media } = database;

import { transformMediaObject } from "../lib/media";
import { userMediaIncludes } from "../lib/userAttributes";

import redisStorage from "../redis/redis";
import MediaService from "./media";
import SocketService from "./socket";
import { runTransaction } from "../lib/transaction";
import { ApplicationError } from "../lib/applicationError";
import TokenService, { SessionRevocationOutcome } from "./token";
import { appLogger } from "../middleware/logging";
import { generateGuid, verifyPassword } from "../lib/utils";
import UserDiscoveryService from "./userDiscovery";

function normalizeNullableMediaId(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const mediaId = Number.parseInt(String(value), 10);
  return Number.isNaN(mediaId) || mediaId <= 0 ? null : mediaId;
}

/** a media object from an earlier transform; a raw foreign key (a number) is not one */
const transformedMedia = (value: unknown): IMedia | null =>
  value && typeof value === "object" && typeof (value as IMedia).url === "string" ? (value as IMedia) : null;

export default class UserService {
  /**
   * Format user to minimal view (for lists, embeds)
   * Includes: id, username, guid, icon, banner, timestamps
   * Excludes: status, preferences, auth methods
   */
  static transformToMinimal(user: any): IUserSimple | null {
    if (!user) return null;
    const userObj = user.toJSON ? user.toJSON() : user;

    // a user that has already been transformed carries its pictures as media
    // objects rather than the raw associations; transforming it again used to
    // drop them, which left the signed-in user with no picture or banner
    const icon = userObj.iconMedia ? transformMediaObject(userObj.iconMedia) : transformedMedia(userObj.icon);
    const banner = userObj.bannerMedia ? transformMediaObject(userObj.bannerMedia) : transformedMedia(userObj.banner);

    const result: IUserSimple = {
      id: userObj.id,
      guid: userObj.guid,

      username: userObj.username,
      displayName: userObj.displayName ?? null,
      ...(userObj.isBot ? { isBot: true } : {}),
      avatarShape: userObj.avatarShape ?? null,
      turbo: userObj.turbo === true,

      icon,
      banner,

      createdAt: userObj.createdAt,
      updatedAt: userObj.updatedAt,
    };

    // only someone from another instance carries one, so local payloads are unchanged
    const instance = userObj.instanceId
      ? guidInstance(userObj.guid)
      : typeof userObj.instance === "string"
        ? userObj.instance
        : null;
    if (instance) result.instance = instance;

    return result;
  }

  /**
   * Format user to full view (for friends, server members)
   * Includes: all minimal fields + activeStatus, statusMessage, statusEmoji
   * Excludes: preferences, auth methods
   */
  static transformToStandard(user: any): IUserFull | null {
    if (!user) return null;

    const simple = this.transformToMinimal(user);
    if (!simple) return null;

    const userObj = user.toJSON ? user.toJSON() : user;

    const result: IUserFull = {
      ...simple,

      activeStatus: userObj.activeStatus,
      mobilePlatform: userObj.activeStatus === "online" ? parseMobilePlatform(userObj.mobilePlatform) : null,
      statusMessage: userObj.statusMessage,
      statusEmoji: userObj.statusEmoji,
    };

    return result;
  }

  /** The public fields of a user that has already been transformed, e.g. for a broadcast. */
  static publicFields(user: IUserSimple): IUserSimple {
    return {
      id: user.id,
      guid: user.guid,
      username: user.username,
      displayName: user.displayName ?? null,
      ...(user.isBot ? { isBot: true } : {}),
      avatarShape: user.avatarShape ?? null,
      turbo: user.turbo === true,
      icon: user.icon ?? null,
      banner: user.banner ?? null,
      ...(user.instance ? { instance: user.instance } : {}),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  /** Format user for instance admins: the standard view plus the instance role. */
  static transformToAdmin(user: any): IAdminUser | null {
    const full = this.transformToStandard(user);
    if (!full) return null;
    const userObj = user.toJSON ? user.toJSON() : user;
    return { ...full, instanceRole: userObj.instanceRole };
  }

  /**
   * Format user to private view (only for current user)
   * Includes: all full fields + instanceRole, preferences, authMethods
   */
  static transformToPrivate(user: any): IUserOwn | null {
    if (!user) return null;

    const full = this.transformToStandard(user);
    if (!full) return null;

    const userObj = user.toJSON ? user.toJSON() : user;

    const result: IUserOwn = {
      ...full,

      instanceRole: userObj.instanceRole,
      searchVisibility: userObj.searchVisibility ?? "mutual_servers",
      messagePolicy: userObj.messagePolicy ?? "friends",

      // parse and return client preferences
      preferences: userObj.preferences
        ? typeof userObj.preferences === "string"
          ? JSON.parse(userObj.preferences)
          : userObj.preferences
        : null,
      authMethods: Array.isArray(userObj.authMethods) ? methodViews(userObj.authMethods) : [],
    };

    return result;
  }

  /**
   * Extract status fields from cached user for socket emission
   * Returns only the fields needed for presence/status updates
   */
  static extractStatusUpdate(userId: number, user: IUserFull): IUserStatusUpdate {
    return {
      userId,
      activeStatus: user.activeStatus,
      mobilePlatform: user.activeStatus === "online" ? parseMobilePlatform(user.mobilePlatform) : null,
      statusMessage: user.statusMessage,
      statusEmoji: user.statusEmoji,
      timestamp: Date.now(),
    };
  }

  static async getByGuid(userGuid: string): Promise<any> {
    const user = await User.findOne({ where: { guid: userGuid } });
    if (!user) return null;
    return user;
  }

  static async getList(): Promise<IAdminUser[]> {
    const users = await User.findAll({
      include: [
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });

    return users.map((user) => this.transformToAdmin(user)!);
  }

  static async getCount(): Promise<number> {
    const count = await User.count();
    return count;
  }

  /**
   * Whether a username is in use on this instance. Names are compared ignoring
   * case, as MariaDB's unique index does; `exceptUserId` lets someone keep their own.
   */
  static async isUsernameTaken(username: string, exceptUserId?: number, transaction?: Transaction): Promise<boolean> {
    const conditions: any[] = [sqlWhere(fn("lower", col("username")), username.toLowerCase())];
    if (exceptUserId !== undefined) conditions.push({ id: { [Op.ne]: exceptUserId } });
    return (await User.count({ where: { [Op.and]: conditions }, transaction })) > 0;
  }

  /**
   * A free username made from `base`, such as an email prefix or a provider's
   * display name. Characters a username can't hold are dropped, and a number is
   * added when the name is taken: alice, alice2, alice3...
   */
  static async allocateUsername(base: string, transaction?: Transaction): Promise<string> {
    const cleaned = (base || "").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, USERNAME_MAX_LENGTH) || "user";
    // one query for every name that could clash, room left for a six-digit number.
    // `_` is a LIKE wildcard, which only over-matches; the set below is exact
    const prefix = cleaned.slice(0, USERNAME_MAX_LENGTH - 6);
    const rows = await User.findAll({
      attributes: ["username"],
      where: sqlWhere(fn("lower", col("username")), { [Op.like]: `${prefix.toLowerCase()}%` }),
      raw: true,
      transaction,
    });
    const taken = new Set(rows.map((row: any) => String(row.username).toLowerCase()));
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? "" : String(n);
      const candidate = cleaned.slice(0, USERNAME_MAX_LENGTH - suffix.length) + suffix;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  /**
   * Create a new local account under a free username made from `base`, with its first sign-in
   * method when given, in one transaction: a failure leaves neither. Every query inside passes
   * the transaction and nothing inside opens another, so a sign-up holds one pooled connection.
   */
  static async createLocalUser(
    base: string,
    values: { instanceRole: string },
    method?: { method: string; methodIdent: string; methodSecret?: string | null; methodData?: string | null },
  ) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await runTransaction(async (transaction) => {
          const where = method && { method: method.method, methodIdent: method.methodIdent };
          if (where && (await UserAuthMethod.findOne({ where, transaction }))) {
            if (method.method === "email")
              throw new ApplicationError("email_taken", API_ERROR_MESSAGES.email_taken, 409);
            throw new ApplicationError("auth_method_taken", API_ERROR_MESSAGES.auth_method_taken, 409);
          }
          const username = await this.allocateUsername(base, transaction);
          const user = await User.create({ guid: generateGuid("user"), username, ...values }, { transaction });
          if (method) await UserAuthMethod.create({ ...method, userId: user.id }, { transaction });
          return user;
        });
      } catch (error: any) {
        // A concurrent sign-up took the name or the method, or MariaDB chose this one as a deadlock
        // victim. Retry in a new transaction: a retry inside this one would read the same snapshot.
        if (attempt < 3 && (error instanceof UniqueConstraintError || error?.parent?.errno === 1213)) continue;
        throw error;
      }
    }
  }

  static async getUserById(id: number, scope = "defaultScope"): Promise<any> {
    const user = await User.scope(scope).findByPk(id);
    if (!user) throw new Error("User not found");
    return user.toJSON();
  }

  /**
   * The same row with the user's pictures beside it, for an answer that is
   * transformed and sent to a client. Without them the transforms report no
   * picture and no banner, which a client keeps as the person having neither.
   */
  static async getUserByIdWithMedia(id: number): Promise<any> {
    const user = await User.findByPk(id, { include: userMediaIncludes(Media) });
    if (!user) throw new Error("User not found");
    return user.toJSON();
  }

  static async getById(id: number): Promise<any> {
    const user = await User.findByPk(id, {
      include: [
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: database.UserAuthMethod,
          as: "authMethods",
          // the view built by methodViews needs these; the password hash is never selected
          attributes: ["id", "method", "methodIdent", "methodData", "emailVerified", "createdAt", "updatedAt"],
        },
      ],
    });

    if (!user) return null;

    return this.transformToPrivate(user);
  }

  /** the status someone picked for themselves, which connecting restores; null for online */
  static async getChosenStatus(userId: number): Promise<IUserStatus | null> {
    const user = await User.findByPk(userId, { attributes: ["chosenStatus"] });
    return USER_STATUSES.includes(user?.chosenStatus) ? user.chosenStatus : null;
  }

  static async getUserAuthMethods(userId: number): Promise<any[]> {
    const authMethods = await UserAuthMethod.scope("noUser").findAll({
      where: { userId },
    });

    return authMethods.map((auth) => auth.toJSON());
  }

  static async getMediaRefs(
    userId: number,
    transaction?: Transaction,
  ): Promise<{ id: number; icon: number | null; banner: number | null; background: number | null } | null> {
    const user = await User.findByPk(userId, {
      attributes: ["id", "icon", "banner", "background"],
      transaction,
    });

    if (!user) return null;

    const userObj = user.toJSON ? user.toJSON() : user;
    return {
      id: userObj.id,
      icon: normalizeNullableMediaId(userObj.icon),
      banner: normalizeNullableMediaId(userObj.banner),
      background: normalizeNullableMediaId(userObj.background),
    };
  }

  /**
   * Fetches a user by ID including standard media associations (iconMedia, bannerMedia)
   * and transforms the result into a standard user representation (`IUserFull`).
   *
   * Use `transformToStandard(user)` directly if a `User` model instance with media associations
   * is already available.
   */
  static async getUserWithStandardFields(id: number, transaction?: any): Promise<IUserFull> {
    const user = await User.findByPk(id, {
      transaction,
      include: [
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });

    if (!user) throw new Error("User not found");

    return this.transformToStandard(user)!;
  }

  // instance role helpers --------------------------------------------------

  /** lowest-id ADMIN, used as the default author for instance-wide imports */
  static async getFirstInstanceAdmin(): Promise<any | null> {
    return User.findOne({ where: { instanceRole: "ADMIN" }, order: [["id", "ASC"]] });
  }

  static async getInstanceRole(userId: number): Promise<IUserInstanceRole> {
    const user = await User.findByPk(userId, { attributes: ["id", "instanceRole"] });
    if (!user) throw new Error("User not found");
    return user.instanceRole as IUserInstanceRole;
  }

  static async setInstanceRole(userId: number, role: IUserInstanceRole): Promise<any> {
    if (!USER_INSTANCE_ROLES.includes(role)) {
      throw new Error("Invalid instance role");
    }

    const user = await User.findByPk(userId);
    if (!user) throw new Error("User not found");
    if (user.instanceId && !REMOTE_USER_INSTANCE_ROLES.includes(role)) {
      throw new Error("A user from another instance can only be allowed or denied here");
    }
    await user.update({ instanceRole: role });
    return user.toJSON();
  }

  static async searchUsers(searchQuery: string, requestingUserId: number): Promise<any[]> {
    const users = await UserDiscoveryService.search(searchQuery, requestingUserId);
    if (users.length === 0) return [];
    // One friendship query for the page, preserving the existing privacy boundary.
    const ids = users.map((user) => user.id);
    const friendships = await database.Friendship.findAll({
      where: {
        status: FriendshipStatus.ACCEPTED,
        [Op.or]: [
          { initiatorId: requestingUserId, recipientId: { [Op.in]: ids } },
          { recipientId: requestingUserId, initiatorId: { [Op.in]: ids } },
        ],
      },
      attributes: ["initiatorId", "recipientId"],
    });
    const friends = new Set(
      friendships.map((friendship) =>
        friendship.initiatorId === requestingUserId ? friendship.recipientId : friendship.initiatorId,
      ),
    );
    return users.map((user) =>
      user.id === requestingUserId || friends.has(user.id)
        ? this.transformToStandard(user)
        : this.transformToMinimal(user),
    );
  }

  static async areFriends(userId1: number, userId2: number): Promise<boolean> {
    if (userId1 === userId2) {
      return true;
    }

    const friendship = await database.Friendship.findOne({
      where: {
        [Op.or]: [
          { initiatorId: userId1, recipientId: userId2 },
          { initiatorId: userId2, recipientId: userId1 },
        ],
        status: FriendshipStatus.ACCEPTED,
      },
      attributes: ["id"],
    });

    return !!friendship;
  }

  /** everyone `userId` has an accepted friendship with */
  static async friendIdsOf(userId: number): Promise<Set<number>> {
    const rows = await database.Friendship.findAll({
      where: { status: FriendshipStatus.ACCEPTED, [Op.or]: [{ initiatorId: userId }, { recipientId: userId }] },
      attributes: ["initiatorId", "recipientId"],
    });
    return new Set(rows.map((row) => (row.initiatorId === userId ? row.recipientId : row.initiatorId)));
  }

  /**
   * Why `senderId` may not message `recipientId` directly: start a conversation
   * with them, add them to a group, or send to them in a one-to-one
   * conversation. Null when they may. A block either way stops it, friends
   * always may, and otherwise the recipient's "Who can message me" decides.
   * Someone on another instance is decided by their home instance instead
   * (`FederationClient.assertDeliverable`), so they are not refused here.
   */
  static async messagingRefusal(
    senderId: number,
    recipientId: number,
  ): Promise<"messaging_blocked" | "messaging_not_allowed" | null> {
    if (senderId === recipientId) return null;
    const rows = await database.Friendship.findAll({
      where: {
        [Op.or]: [
          { initiatorId: senderId, recipientId },
          { initiatorId: recipientId, recipientId: senderId },
        ],
      },
      attributes: ["status"],
    });
    if (rows.some((row) => row.status === FriendshipStatus.BLOCKED)) return "messaging_blocked";
    if (rows.some((row) => row.status === FriendshipStatus.ACCEPTED)) return null;

    const recipient = await User.findByPk(recipientId, { attributes: ["instanceId", "messagePolicy"] });
    if (!recipient || recipient.instanceId) return null;
    let allowed = false;
    if (recipient.messagePolicy === "everyone") allowed = true;
    else if (recipient.messagePolicy === "mutual_servers")
      allowed = await UserDiscoveryService.sharesServer(senderId, recipientId);
    else if (recipient.messagePolicy === "friends_of_friends") {
      const [senderFriends, recipientFriends] = await Promise.all([
        this.friendIdsOf(senderId),
        this.friendIdsOf(recipientId),
      ]);
      allowed = [...senderFriends].some((id) => recipientFriends.has(id));
    }
    return allowed ? null : "messaging_not_allowed";
  }

  static async canViewFullUserProfile(viewerUserId: number, targetUserId: number): Promise<boolean> {
    return this.areFriends(viewerUserId, targetUserId);
  }

  static async canViewUserStatus(viewerUserId: number, targetUserId: number): Promise<boolean> {
    if (viewerUserId === targetUserId) {
      return true;
    }

    if (await this.areFriends(viewerUserId, targetUserId)) {
      return true;
    }

    // A shared server or conversation grants presence only within the same instance.
    const users = await User.findAll({
      where: { id: [viewerUserId, targetUserId] },
      attributes: ["id", "instanceId"],
    });
    if (users.length !== 2 || users[0].instanceId !== users[1].instanceId) return false;

    if (await UserDiscoveryService.sharesServer(viewerUserId, targetUserId)) return true;

    const viewerDmMemberships = await database.ChannelMember.findAll({
      where: { userId: viewerUserId },
      include: [
        {
          model: database.Channel,
          as: "channel",
          where: {
            serverId: { [Op.is]: null },
          },
          attributes: ["id"],
        },
      ],
      attributes: ["channelId"],
    });

    const sharedDmChannelIds = viewerDmMemberships.map((membership) => membership.channelId);

    if (sharedDmChannelIds.length === 0) {
      return false;
    }

    const sharedDmMember = await database.ChannelMember.findOne({
      where: {
        userId: targetUserId,
        channelId: { [Op.in]: sharedDmChannelIds },
      },
      attributes: ["channelId"],
    });

    return !!sharedDmMember;
  }

  static async findByUsername(username: string): Promise<any> {
    const user = await User.findOne({
      where: { username },
      include: [
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });

    if (!user) return null;

    return this.transformToStandard(user);
  }

  /**
   * Update user profile fields (status, username, preferences, etc.)
   * Returns updated IUserFull, caller is responsible for caching if needed
   *
   * @example
   * await UserService.updateUser(userId, { activeStatus: "online" });
   * await UserService.updateUser(userId, { statusMessage: "At work", username: "john" });
   */
  static async updateUser(userId: number, changes: Partial<any>): Promise<IUserFull | null> {
    // Ensure no media fields are passed to this method
    if ("icon" in changes || "banner" in changes || "background" in changes) {
      throw new Error("Use updateUserMedia() to update media. This method handles profile fields only.");
    }

    const user = await User.findByPk(userId);
    if (!user) return null;

    // validate activeStatus if provided
    if (changes.activeStatus) {
      if (!USER_STATUSES.includes(changes.activeStatus.toLowerCase())) {
        throw new Error(`invalid activeStatus: ${changes.activeStatus}. allowed values: ${USER_STATUSES.join(", ")}`);
      }
      // normalize to lowercase
      changes.activeStatus = changes.activeStatus.toLowerCase();
      changes.mobilePlatform = changes.activeStatus === "online" ? await SocketService.getMobilePlatform(userId) : null;
    }

    // validate statusMessage length if provided
    if (changes.statusMessage && changes.statusMessage.length > MAX_STATUS_MESSAGE_LENGTH) {
      throw new Error(`statusMessage must be ${MAX_STATUS_MESSAGE_LENGTH} characters or less`);
    }

    await user.update(changes);
    return await this.getUserWithStandardFields(userId);
  }

  /** The joke application is checked locally; only its cosmetic unlock is stored. */
  static async unlockTurbo(userId: number): Promise<IUserOwn | null> {
    await runTransaction(async (transaction) => {
      const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user || user.turbo) return;
      const preferences = user.preferences ? JSON.parse(user.preferences) : {};
      await user.update(
        { turbo: true, preferences: JSON.stringify({ ...preferences, colorTheme: "pure-gold", colorCss: "" }) },
        { transaction },
      );
    });
    return this.getById(userId);
  }

  /** Remove the cosmetic status while keeping the user's appearance choices. */
  static async disableTurbo(userId: number): Promise<IUserOwn | null> {
    await runTransaction(async (transaction) => {
      const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (user?.turbo) await user.update({ turbo: false }, { transaction });
    });
    return this.getById(userId);
  }

  /**
   * Update user media (icon and/or banner)
   * Media values: undefined = skip, null = clear, number = link new media
   * Returns updated user, caller is responsible for caching if needed
   *
   * @example
   * // Set new icon
   * await UserService.updateUserMedia(userId, { icon: mediaId });
   *
   * @example
   * // Clear banner
   * await UserService.updateUserMedia(userId, { banner: null });
   *
   * @example
   * // Set icon and clear banner
   * await UserService.updateUserMedia(userId, { icon: mediaId, banner: null });
   */
  static async updateUserMedia(
    userId: number,
    mediaUpdate: { icon?: number | null; banner?: number | null; background?: number | null } = {},
    outerTransaction?: Transaction,
  ): Promise<IUserFull | null> {
    // Track what needs to be linked/removed
    const linkedMediaIds: number[] = [];
    const removedMediaIds: number[] = [];

    const update = async (transaction: any) => {
      const user = await User.findByPk(userId, { transaction });
      if (!user) return null;

      const changes: Partial<any> = {};

      for (const field of ["icon", "banner", "background"] as const) {
        const newId = mediaUpdate[field];
        if (newId === undefined) continue;
        const oldId = normalizeNullableMediaId(user[field]);

        // Clear it
        if (newId === null && oldId) {
          removedMediaIds.push(oldId);
          changes[field] = null;
        }
        // Set a new one
        else if (typeof newId === "number" && newId > 0 && newId !== oldId) {
          linkedMediaIds.push(newId);
          if (oldId) removedMediaIds.push(oldId);
          changes[field] = newId;
        }
      }

      // Only update if there are changes
      if (Object.keys(changes).length > 0) {
        await user.update(changes, { transaction });
      }

      // Mark media accordingly
      if (linkedMediaIds.length > 0) {
        await MediaService.markMedia(linkedMediaIds, "linked", transaction);
      }

      if (removedMediaIds.length > 0) {
        await MediaService.markMedia(removedMediaIds, "removed", transaction);
      }

      return await this.getUserWithStandardFields(userId, transaction);
    };

    // part of a caller's transaction, such as a bot's profile being saved with its audit entry
    return outerTransaction ? update(outerTransaction) : database.sequelize.transaction(update);
  }

  static async deleteUserAccount(userId: number): Promise<void> {
    await runTransaction(async (transaction) => {
      await this.assertAccountsCanBeDeleted([userId], transaction);
      await this.deleteUserAccountInTransaction(userId, transaction);
    });
  }

  /**
   * A person deleting their own account. An email sign-in needs its password, so a session alone
   * cannot remove the account; accounts with only OAuth sign-ins have no password to confirm.
   */
  static async deleteOwnAccount(userId: number, currentPassword: unknown): Promise<SessionRevocationOutcome> {
    return runTransaction(async (transaction) => {
      await this.assertAccountsCanBeDeleted([userId], transaction);
      await this.assertCurrentPasswordForDeletion(userId, currentPassword, transaction);
      return this.deleteUserAccountInTransaction(userId, transaction);
    });
  }

  private static async assertCurrentPasswordForDeletion(
    userId: number,
    currentPassword: unknown,
    transaction: Transaction,
  ): Promise<void> {
    // locked the same way a password change locks it, so the check and the deletion cannot interleave with one
    const emailMethod = await database.UserAuthMethod.scope("withSecret").findOne({
      where: { userId, method: "email" },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!emailMethod) return;
    if (typeof currentPassword !== "string" || !currentPassword) {
      throw new ApplicationError("invalid_parameters", "Enter your current password to delete your account.");
    }
    if (!(await verifyPassword(currentPassword, emailMethod.methodSecret))) {
      throw new ApplicationError("unauthorized", "Your current password is incorrect.", 401);
    }
  }

  static async assertAccountsCanBeDeleted(userIds: number[], transaction: Transaction): Promise<void> {
    const users = await User.findAll({
      where: { [Op.or]: [{ instanceRole: "ADMIN" }, { id: userIds }] },
      order: [["id", "ASC"]],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (userIds.some((id) => !users.some((user) => user.id === id))) {
      throw new ApplicationError("not_found", "One or more users no longer exist.", 404);
    }
    const admins = users.filter((user) => user.instanceRole === "ADMIN");
    if (admins.length && admins.every((user) => userIds.includes(user.id))) {
      throw new ApplicationError("invalid_parameters", "Keep at least one instance administrator.");
    }
    // createdBy is the canonical owner and changes when server ownership transfers.
    const owned = await database.Server.findOne({
      where: { createdBy: userIds },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (owned) {
      throw new ApplicationError(
        "invalid_parameters",
        "Transfer ownership of every server owned by the selected users before deleting them.",
      );
    }
  }

  /** Caller holds account locks and has checked the entire batch before any deletion. */
  static async deleteUserAccountInTransaction(
    userId: number,
    transaction: Transaction,
  ): Promise<SessionRevocationOutcome> {
    const botIdentity = await database.ServerBot.findOne({
      where: { userId, deletedAt: null },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (botIdentity) {
      await botIdentity.update({ enabled: false, deletedAt: new Date() }, { transaction });
      await database.ServerAuditLog.create(
        {
          serverId: botIdentity.serverId,
          actorId: null,
          action: "bot_delete",
          targetType: "bot",
          targetId: botIdentity.id,
          targetName: botIdentity.name,
          details: { userId, authorizedBy: botIdentity.authorizedBy, reason: "account_deleted" },
        },
        { transaction },
      );
    }
    // Removing a human approver leaves server-owned identities visible as
    // suspended, but destroys their old credentials before any later reapproval.
    const approvedBots = await database.ServerBot.findAll({
      where: { authorizedBy: userId, deletedAt: null },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const botRevocations: SessionRevocationOutcome[] = [];
    for (const approvedBot of approvedBots) {
      botRevocations.push(await TokenService.revokeSessionsForUser(approvedBot.userId, transaction));
      await database.UserToken.destroy({ where: { userId: approvedBot.userId }, transaction });
    }
    const serverMemberships = await database.ServerMember.findAll({
      where: { userId },
      attributes: ["serverId"],
      transaction,
    });
    const privateMemberships = await database.ChannelMember.findAll({
      where: { userId },
      attributes: ["channelId"],
      include: [{ model: database.Channel, as: "channel", where: { serverId: null }, attributes: [] }],
      transaction,
    });
    const media = await this.getMediaRefs(userId, transaction);
    const ownedMedia = await Media.findAll({ where: { createdBy: userId }, attributes: ["id"], transaction });
    const pictures = media ? [media.icon, media.banner, media.background].filter((id): id is number => !!id) : [];
    const cleanupMedia = [...new Set<number>([...pictures, ...ownedMedia.map((row) => row.id)])];
    const outcome = await TokenService.revokeSessionsForUser(userId, transaction);
    transaction.afterCommit(() => {
      if (botRevocations.some((revocation) => revocation.voiceDisconnectPending)) {
        outcome.voiceDisconnectPending = true;
        outcome.warning =
          "The account and affected bot credentials were revoked. Voice disconnection is pending and will be retried automatically.";
      }
    });

    // Delete explicitly: production migrations and sync-created schemas do not
    // all have the same foreign keys, and profile/activity counters have none.
    for (const model of [
      database.UserAuthMethod,
      database.UserVault,
      database.UserPublicKey,
      database.UserToken,
      database.UserProfile,
      database.UserBadge,
      database.UserIpAddress,
      database.UserActionCount,
      database.UserNotificationSetting,
      database.CalendarReminder,
      database.CalendarInvitation,
      database.CalendarRead,
      database.UserPushDevice,
      database.AnalyticsDashboard,
      database.ChannelRead,
      database.PollVote,
      database.ServerMemberRole,
      database.ServerMember,
      database.ChannelMember,
      database.ModerationNotice,
      database.ServerBan,
    ]) {
      await model.destroy({ where: { userId }, transaction });
    }
    await database.UserPeerSetting.destroy({ where: { [Op.or]: [{ userId }, { peerId: userId }] }, transaction });
    await database.Friendship.destroy({
      where: { [Op.or]: [{ initiatorId: userId }, { recipientId: userId }] },
      transaction,
    });
    await database.MessageReaction.destroy({ where: { createdBy: userId }, transaction });
    const invites = await database.ServerInvite.findAll({
      where: { [Op.or]: [{ inviterId: userId }, { inviteeId: userId }] },
      transaction,
    });
    const inviteMessageIds = invites.map((invite) => invite.messageId).filter(Boolean);
    if (inviteMessageIds.length) {
      await database.Message.update({ inviteStatus: "cancelled" }, { where: { id: inviteMessageIds }, transaction });
    }
    await database.ServerInvite.destroy({
      where: { [Op.or]: [{ inviterId: userId }, { inviteeId: userId }] },
      transaction,
    });

    // Shared content survives with no author, including attachments, emoji,
    // polls and pins. Never transfer authorship to the deleting administrator.
    for (const model of [
      database.Message,
      database.Channel,
      database.Media,
      database.EmojiPack,
      database.CustomEmoji,
      database.ChannelPin,
      database.Poll,
      database.Badge,
      database.Activity,
      database.ServerSound,
      database.ServerInviteLink,
    ]) {
      await model.update({ createdBy: null }, { where: { createdBy: userId }, transaction });
    }
    await database.UserBadge.update({ assignedBy: null }, { where: { assignedBy: userId }, transaction });
    await database.ServerBan.update({ bannedBy: null }, { where: { bannedBy: userId }, transaction });
    await database.ServerBan.update({ noteUpdatedBy: null }, { where: { noteUpdatedBy: userId }, transaction });
    await database.IpBan.update({ userId: null }, { where: { userId }, transaction });
    await User.destroy({ where: { id: userId }, transaction });
    if (cleanupMedia.length) await MediaService.markMedia(cleanupMedia, "removed", transaction);
    transaction.afterCommit(async () => {
      try {
        // its cached permissions name an id never given out again, and expire within a day
        await redisStorage.userLive.removeUserLive(userId);
      } catch {
        // One cache failure must not skip the remaining batch's session
        // revocation callbacks after every account has already been deleted.
        appLogger.warn("Deleted account cache cleanup is pending", { userId });
      }
      const notifications = await Promise.allSettled([
        ...serverMemberships.map(({ serverId }) =>
          SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_LEFT, { serverId, userId }),
        ),
        ...privateMemberships.map(({ channelId }) =>
          SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MEMBER_LEFT, { channelId, userId }),
        ),
      ]);
      if (notifications.some((notification) => notification.status === "rejected")) {
        appLogger.warn("Deleted account membership notification unavailable", { userId });
      }
    });
    return outcome;
  }

  // get all users who should receive live status events for a user
  // includes: friends, server members, and dm channel members
  static async getUsersForLiveStatusEvent(userId: number, presenceOnly = false): Promise<Set<number>> {
    const userIds = new Set<number>();

    try {
      // 1. get all friends with accepted friendship
      const friendships = await database.Friendship.findAll({
        where: {
          [Op.or]: [{ initiatorId: userId }, { recipientId: userId }],
          status: FriendshipStatus.ACCEPTED,
        },
        attributes: ["initiatorId", "recipientId"],
      });

      friendships.forEach((friendship) => {
        if (friendship.initiatorId === userId) {
          userIds.add(friendship.recipientId);
        } else {
          userIds.add(friendship.initiatorId);
        }
      });
      const friendIds = new Set(userIds);

      // 2. get all server members in servers where the user is a member
      const serverMemberships = await database.ServerMember.findAll({
        where: { userId },
        attributes: ["serverId"],
      });

      const serverIds = serverMemberships.map((sm) => sm.serverId);

      if (serverIds.length > 0) {
        // each person once, however many servers they share with this user
        const serverMembers = await database.ServerMember.findAll({
          where: {
            serverId: { [Op.in]: serverIds },
            userId: { [Op.ne]: userId },
          },
          attributes: [[fn("DISTINCT", col("userId")), "userId"]],
          raw: true,
        });

        serverMembers.forEach((member: any) => userIds.add(Number(member.userId)));
      }

      // 3. get all users in dm channels (channels without serverId) where the user is a member
      const dmChannelMemberships = await database.ChannelMember.findAll({
        where: { userId },
        include: [
          {
            model: database.Channel,
            as: "channel",
            where: {
              serverId: { [Op.is]: null }, // dm channels have no serverId
            },
            attributes: ["id"],
          },
        ],
        attributes: ["channelId"],
      });

      const dmChannelIds = dmChannelMemberships.map((dcm) => dcm.channelId);

      if (dmChannelIds.length > 0) {
        const dmChannelMembers = await database.ChannelMember.findAll({
          where: {
            channelId: { [Op.in]: dmChannelIds },
            userId: { [Op.ne]: userId },
          },
          attributes: [[fn("DISTINCT", col("userId")), "userId"]],
          raw: true,
        });

        dmChannelMembers.forEach((member: any) => userIds.add(Number(member.userId)));
      }

      if (presenceOnly && userIds.size) {
        const source = await User.findByPk(userId, { attributes: ["instanceId"] });
        if (!source) return new Set();
        const peers = await User.findAll({ where: { id: [...userIds] }, attributes: ["id", "instanceId"] });
        for (const peer of peers) {
          if (peer.instanceId !== source.instanceId && !friendIds.has(peer.id)) userIds.delete(peer.id);
        }
      }
      return userIds;
    } catch (error) {
      console.error("error getting users for live status event", error);
      return new Set();
    }
  }

  // set user offline and broadcast to friends, server members, and dm members
  static async setUserOfflineAndBroadcast(userId: number): Promise<void> {
    // update user activeStatus to offline in database
    const updatedUser = await this.updateUser(userId, { activeStatus: "offline" });
    if (!updatedUser) return;

    // cache the user with offline status
    await redisStorage.userLive.setUserLive(userId, updatedUser);

    // broadcast status change to friends, server members, and dm members
    const statusUpdate = this.extractStatusUpdate(userId, updatedUser);
    await SocketService.emitToLiveStatusSubscribers(userId, SocketEventType.USER_STATUS, statusUpdate);
  }

  // get all pending approval users (those with instanceRole = "NEW")
  static async getPendingUsers(): Promise<IUserFull[]> {
    const users = await User.findAll({
      where: { instanceRole: "NEW" },
      include: [
        {
          model: database.Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: database.Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });

    // transform to standard user format
    const result = users.map((user) => this.transformToStandard(user));
    return result;
  }

  // update a user's instance role with validation
  static async updateUserInstanceRole(userId: number, newRole: IUserInstanceRole): Promise<IAdminUser | null> {
    if (!USER_INSTANCE_ROLES.includes(newRole)) {
      throw new Error(`invalid instance role: ${newRole}. allowed values: ${USER_INSTANCE_ROLES.join(", ")}`);
    }

    const user = await User.findByPk(userId, {
      include: [
        {
          model: database.Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: database.Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });

    if (!user) {
      return null;
    }
    if (user.instanceId && !REMOTE_USER_INSTANCE_ROLES.includes(newRole)) {
      throw new Error("A user from another instance can only be allowed or denied here");
    }

    await user.update({ instanceRole: newRole });
    if (newRole === "DENIED" || newRole === "NEW") {
      const TokenService = require("./token").default as typeof import("./token").default;
      await TokenService.revokeSessionsForUser(userId);
    }
    return this.transformToAdmin(user);
  }
}
