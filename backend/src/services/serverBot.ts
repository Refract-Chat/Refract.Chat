import { Op, Transaction, UniqueConstraintError } from "sequelize";
import {
  ALL_CHANNEL_PERMISSIONS,
  ALL_SERVER_PERMISSIONS,
  BOT_ALLOWED_CHANNEL_PERMISSIONS,
  BOT_ALLOWED_SERVER_PERMISSIONS,
  expandServerPermissions,
  channelPermissions,
  ICreateServerBot,
  IServerBot,
  IServerBotLimits,
  IServerBotPreview,
  IServerBotProfileUpdate,
  IUserProfileUpdatedEvent,
  MediaType,
  IUpdateServerBot,
  parsePermissionMask,
  serializePermissions,
  serverPermissions,
  SocketEventType,
  USERNAME_PATTERN,
  usernameFromName,
} from "@refract-chat/sdk";
import database from "../../models";
import { ApplicationError } from "../lib/applicationError";
import { runTransaction } from "../lib/transaction";
import { generateGuid, toEpochMs } from "../lib/utils";
import PermissionService from "./permission";
import SocketService from "./socket";
import AccessAnnounceService from "./accessAnnounce";
import TokenService from "./token";
import UserService from "./user";
import { appLogger } from "../middleware/logging";
import BotAccessService from "./botAccess";
import ConfigLibrary from "../lib/config";
import MediaService from "./media";
import ProfileVideoService from "./profileVideo";
import { transformMediaObject } from "../lib/media";
import ProfileService from "./profile";
import FederationEvents from "../federation/events";

const {
  ServerBot,
  User,
  Server,
  ServerMember,
  ServerMemberRole,
  ServerRole,
  Channel,
  ChannelServerRole,
  UserToken,
  ServerAuditLog,
  ServerBan,
  Media,
} = database;

const invalid = (message: string): never => {
  throw new ApplicationError("invalid_parameters", message, 400);
};
const forbidden = (message: string): never => {
  throw new ApplicationError("insufficient_permissions", message, 403);
};
const notFound = (): never => {
  throw new ApplicationError("not_found", "Bot or server not found", 404);
};
const handleTaken = (): never => {
  throw new ApplicationError("username_taken", "That handle is already taken. Choose another.", 409);
};

/** A handle as typed, or a 400 explaining what a handle can hold. */
function validateUsername(value: unknown): string {
  if (typeof value !== "string" || !USERNAME_PATTERN.test(value.trim()))
    invalid("Bot handles use at most 32 letters, numbers, underscores, dots and dashes");
  return (value as string).trim();
}

/** Pictures on a bot's profile, and the kind of upload each must be. */
const PROFILE_PICTURES = [
  ["icon", MediaType.USER_ICON],
  ["banner", MediaType.USER_BANNER],
  ["background", MediaType.USER_BACKGROUND],
] as const;

/** API masks are hex strings, never JS numbers, truthy flags, or arbitrary BigInt input. */
function validateMask(value: unknown, allowed: bigint, name: string): string {
  if (typeof value !== "string" || !/^(?:0x)?[0-9a-f]{1,64}$/i.test(value))
    invalid(`${name} must be a hexadecimal permission mask`);
  const parsed = parsePermissionMask(value);
  if ((parsed & ~allowed) !== 0n) invalid(`${name} contains unsupported bot permissions`);
  return serializePermissions(parsed);
}

type Authority = {
  server: any;
  actor: any;
  membership: any;
  roles: any[];
  owner: boolean;
  admin: boolean;
  serverMask: bigint;
  channelMask: bigint;
  highestPosition: number;
};

export default class ServerBotService {
  static validateInput(input: unknown, creating: true): ICreateServerBot;
  static validateInput(input: unknown, creating: false): IUpdateServerBot;
  static validateInput(input: unknown, creating: boolean): ICreateServerBot | IUpdateServerBot {
    if (!input || typeof input !== "object" || Array.isArray(input)) invalid("Bot settings must be an object");
    const body = input as Record<string, unknown>;
    const allowed = [
      "name",
      "username",
      "description",
      "roleIds",
      "serverPermissionMask",
      "channelPermissionMask",
      ...(creating ? [] : ["enabled"]),
    ];
    if (Object.keys(body).some((key) => !allowed.includes(key))) invalid("Unknown bot setting");
    if (!creating && Object.keys(body).length === 0) invalid("Provide at least one bot setting");
    const result: any = {};
    if (creating || "name" in body) {
      if (
        typeof body.name !== "string" ||
        !body.name.trim() ||
        body.name.trim().length > 32 ||
        /[\u0000-\u001f\u007f]/.test(body.name)
      )
        invalid("Bot name must be between 1 and 32 characters");
      result.name = (body.name as string).trim();
    }
    if ("username" in body) result.username = validateUsername(body.username);
    if ("description" in body) {
      if (body.description !== null && (typeof body.description !== "string" || body.description.length > 500))
        invalid("Bot description must be at most 500 characters");
      result.description = typeof body.description === "string" ? body.description.trim() || null : null;
    }
    if (creating || "roleIds" in body) {
      if (
        !Array.isArray(body.roleIds) ||
        body.roleIds.length === 0 ||
        body.roleIds.length > 100 ||
        body.roleIds.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
        new Set(body.roleIds).size !== body.roleIds.length
      )
        invalid("Choose between 1 and 100 distinct server roles");
      result.roleIds = body.roleIds;
    }
    if (creating || "serverPermissionMask" in body)
      result.serverPermissionMask = validateMask(
        body.serverPermissionMask,
        BOT_ALLOWED_SERVER_PERMISSIONS,
        "Server permissions",
      );
    if (creating || "channelPermissionMask" in body)
      result.channelPermissionMask = validateMask(
        body.channelPermissionMask,
        BOT_ALLOWED_CHANNEL_PERMISSIONS,
        "Channel permissions",
      );
    if ("enabled" in body) {
      if (typeof body.enabled !== "boolean") invalid("Enabled must be a boolean");
      result.enabled = body.enabled;
    }
    return result;
  }

  /** Read current authority under the same transaction as the credential mutation. */
  private static async authority(serverId: number, actorId: number, transaction: Transaction): Promise<Authority> {
    const opts = { transaction, lock: transaction.LOCK.UPDATE };
    const server = await Server.findByPk(serverId, opts);
    if (!server || server.instanceId) notFound();
    // one of ours, or a member from another instance acting through their own
    const actor = await User.findByPk(actorId, opts);
    if (!(await BotAccessService.canApprove(actor, transaction)))
      forbidden("A human account in good standing is required to manage bots");
    const membership = await ServerMember.findOne({ where: { serverId, userId: actorId }, ...opts });
    if (
      !membership ||
      (await ServerBan.findOne({
        where: { serverId, userId: actorId, [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: new Date() } }] },
        ...opts,
      }))
    )
      forbidden("Server membership is required to manage bots");
    const assignments = await ServerMemberRole.findAll({ where: { serverId, userId: actorId }, ...opts });
    const roles = await ServerRole.findAll({ where: { serverId, id: assignments.map((row) => row.roleId) }, ...opts });
    const owner = server.createdBy === actorId;
    const rawMask = roles.reduce((mask, role) => mask | parsePermissionMask(role.serverPermissionMask), 0n);
    const admin = owner || (rawMask & serverPermissions.server_admin) !== 0n;
    const serverMask = admin ? ALL_SERVER_PERMISSIONS : expandServerPermissions(rawMask);
    if (!admin && (serverMask & serverPermissions.create_bots) === 0n)
      forbidden("Creating and managing bots requires Create bots permission");
    return {
      server,
      actor,
      membership,
      roles,
      owner,
      admin,
      serverMask,
      channelMask: admin
        ? ALL_CHANNEL_PERMISSIONS
        : roles.reduce((mask, role) => mask | parsePermissionMask(role.defaultChannelPermissionMask), 0n),
      highestPosition: owner ? -1 : roles.reduce((position, role) => Math.min(position, role.position), Infinity),
    };
  }

  private static async ownedBot(serverId: number, botId: number, authority: Authority, transaction: Transaction) {
    const bot = await ServerBot.findOne({
      where: { id: botId, serverId, deletedAt: null },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!bot || (!authority.admin && bot.createdBy !== authority.actor.id)) notFound();
    return bot;
  }

  /** A lower role can expose a private channel the creator cannot see. Check the actual channel grants too. */
  private static async validateGrant(
    authority: Authority,
    input: ICreateServerBot,
    transaction: Transaction,
  ): Promise<IServerBotPreview> {
    if (authority.membership.timeoutUntil && new Date(authority.membership.timeoutUntil).getTime() > Date.now())
      forbidden("Timed-out members cannot issue or expand bot access");
    const { server } = authority;
    const opts = { transaction, lock: transaction.LOCK.UPDATE };
    const roles = await ServerRole.findAll({ where: { serverId: server.id, id: input.roleIds }, ...opts });
    if (roles.length !== input.roleIds.length) invalid("Every selected role must belong to this server");
    for (const role of roles) {
      if (
        role.systemKey === "owner" ||
        (parsePermissionMask(role.serverPermissionMask) & serverPermissions.server_admin) !== 0n
      )
        forbidden("Bots cannot hold owner or administrator roles");
      if (!authority.owner && role.position <= authority.highestPosition)
        forbidden("Bot roles must be below your highest role");
    }
    const serverCap = parsePermissionMask(input.serverPermissionMask);
    const channelCap = parsePermissionMask(input.channelPermissionMask);
    if ((serverCap & ~authority.serverMask) !== 0n || (channelCap & ~authority.channelMask) !== 0n)
      forbidden("You can only grant bot privileges you hold yourself");
    const channels = await Channel.findAll({
      where: { serverId: server.id },
      order: [
        ["position", "ASC"],
        ["id", "ASC"],
      ],
      ...opts,
    });
    const overrides = await ChannelServerRole.findAll({ where: { serverId: server.id }, ...opts });
    const byChannel = new Map<number, Map<number, any>>();
    for (const override of overrides) {
      const map = byChannel.get(override.channelId) ?? new Map();
      map.set(override.roleId, override);
      byChannel.set(override.channelId, map);
    }
    const maskFor = (channel: any, assigned: any[]) => {
      let allow = 0n;
      let deny = 0n;
      for (const role of assigned) {
        const override = byChannel.get(channel.id)?.get(role.id);
        if (channel.isPrivate && !override) continue;
        allow |=
          parsePermissionMask(role.defaultChannelPermissionMask) | parsePermissionMask(override?.allowPermissionMask);
        deny |= parsePermissionMask(override?.denyPermissionMask);
      }
      return allow & ~deny;
    };
    const preview: IServerBotPreview = {
      serverPermissionMask: serializePermissions(
        expandServerPermissions(
          roles.reduce((mask, role) => mask | parsePermissionMask(role.serverPermissionMask), 0n),
        ) &
          serverCap &
          authority.serverMask,
      ),
      channels: [],
    };
    for (const channel of channels) {
      const granted = maskFor(channel, roles) & channelCap;
      const actorMask = authority.admin ? ALL_CHANNEL_PERMISSIONS : maskFor(channel, authority.roles);
      if ((granted & ~actorMask) !== 0n) forbidden("Selected bot roles would grant channel access you do not hold");
      if ((actorMask & channelPermissions.view_channel) !== 0n)
        preview.channels.push({
          id: channel.id,
          name: channel.name ?? null,
          type: channel.type,
          permissions: serializePermissions(granted & BOT_ALLOWED_CHANNEL_PERMISSIONS),
        });
    }
    return preview;
  }

  private static async roleIds(bot: any, transaction?: Transaction): Promise<number[]> {
    const rows = await ServerMemberRole.findAll({
      where: { serverId: bot.serverId, userId: bot.userId },
      attributes: ["roleId"],
      transaction,
    });
    return rows.map((row) => row.roleId).sort((a, b) => a - b);
  }

  private static async dto(bot: any, transaction?: Transaction): Promise<IServerBot> {
    const token = await UserToken.findOne({
      where: { userId: bot.userId, tokenType: "BOT" },
      attributes: ["lastUsedAt", "expiresAt"],
      transaction,
    });
    const approver = await User.findByPk(bot.authorizedBy, { attributes: ["username", "displayName"], transaction });
    const user = await User.findByPk(bot.userId, { attributes: ["icon", "username", "guid"], transaction });
    const icon = user?.icon ? await Media.findByPk(user.icon, { transaction }) : null;
    const assessment = await BotAccessService.assess(bot.userId, bot.serverId, transaction, bot);
    let status: IServerBot["status"] = "active";
    let statusReason: string | null = null;
    if (!bot.enabled) {
      status = "disabled";
      statusReason = "This bot is disabled.";
    } else if (assessment.reason) {
      status = "suspended";
      statusReason = assessment.reason;
    } else if (!token) {
      status = "missing_token";
      statusReason = "Regenerate a token to connect this bot.";
    } else if (!token.expiresAt || new Date(token.expiresAt).getTime() <= Date.now()) {
      status = "expired";
      statusReason = "The token has expired. Regenerate it to reconnect this bot.";
    }
    return {
      id: bot.id,
      serverId: bot.serverId,
      userId: bot.userId,
      userGuid: user?.guid ?? "",
      name: bot.name,
      username: user?.username ?? "",
      description: bot.description ?? null,
      roleIds: await this.roleIds(bot, transaction),
      serverPermissionMask: bot.serverPermissionMask,
      channelPermissionMask: bot.channelPermissionMask,
      enabled: bot.enabled,
      createdBy: bot.createdBy,
      authorizedBy: bot.authorizedBy,
      authorizedByName: approver?.displayName || approver?.username || null,
      status,
      statusReason,
      icon: icon?.status === "linked" ? transformMediaObject(icon) : null,
      createdAt: toEpochMs(bot.createdAt)!,
      lastUsedAt: toEpochMs(token?.lastUsedAt),
      expiresAt: toEpochMs(token?.expiresAt),
    };
  }

  private static async limits(serverId: number, actorId: number, transaction: Transaction): Promise<IServerBotLimits> {
    const config = ConfigLibrary.getBotsConfig();
    const serverUsed = await ServerBot.count({ where: { serverId, deletedAt: null }, transaction });
    const creatorUsed = await ServerBot.count({
      where: { serverId, createdBy: actorId, deletedAt: null },
      transaction,
    });
    return {
      server: { used: serverUsed, max: config.maxPerServer },
      creator: { used: creatorUsed, max: config.maxPerCreator },
    };
  }

  static async preview(serverId: number, actorId: number, input: unknown) {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).some((key) => !["roleIds", "serverPermissionMask", "channelPermissionMask"].includes(key))
    )
      invalid("Provide only bot roles and permission limits");
    const settings = this.validateInput({ ...(input as Record<string, unknown>), name: "Preview" }, true);
    return runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      return { preview: await this.validateGrant(authority, settings, transaction) };
    });
  }

  private static async audit(bot: any, actorId: number, action: string, transaction: Transaction) {
    // Credential mutations and their audit evidence commit together; token values never enter details.
    await ServerAuditLog.create(
      {
        serverId: bot.serverId,
        actorId,
        action,
        targetType: "bot",
        targetId: bot.id,
        targetName: bot.name,
        details: {
          userId: bot.userId,
          authorizedBy: bot.authorizedBy,
          enabled: bot.enabled,
          roleIds: await this.roleIds(bot, transaction),
          serverPermissionMask: bot.serverPermissionMask,
          channelPermissionMask: bot.channelPermissionMask,
        },
      },
      { transaction },
    );
  }

  private static invalidateAfterCommit(
    bot: any,
    transaction: Transaction,
    announcement?: { event: string; data: any },
  ) {
    transaction.afterCommit(async () => {
      SocketService.disconnectUser(bot.userId);
      try {
        await PermissionService.invalidateServerMember(bot.serverId, bot.userId);
      } catch {
        // Bot caps and identity state are re-read on every access; a cache outage
        // must not turn a committed rotation into a lost one-time token response.
        appLogger.warn("Bot access changed; permission cache invalidation needs retry", {
          serverId: bot.serverId,
          userId: bot.userId,
        });
      }
      try {
        // other members see the bot's roles; its own session was just ended
        if (announcement) await SocketService.emitToServer(bot.serverId, announcement.event, announcement.data);
        else await AccessAnnounceService.memberRolesChanged(bot.serverId, [bot.userId]);
      } catch {
        appLogger.warn("Bot access changed; member notification failed", {
          serverId: bot.serverId,
          userId: bot.userId,
        });
      }
    });
  }

  /**
   * Everyone who might be drawing the bot redraws its name, handle and
   * pictures, and fetches any open profile of it again, as when a person
   * edits theirs. Its access is unchanged, so its session is left alone.
   */
  private static announceProfileAfterCommit(bot: any, transaction: Transaction) {
    transaction.afterCommit(async () => {
      try {
        const user = await UserService.getUserWithStandardFields(bot.userId);
        const event: IUserProfileUpdatedEvent = { userId: bot.userId, user: UserService.publicFields(user) };
        await SocketService.emitToLiveStatusSubscribers(bot.userId, SocketEventType.USER_PROFILE_UPDATED, event);
        await FederationEvents.userUpdated(bot.userId);
      } catch {
        appLogger.warn("Bot profile changed; member notification failed", {
          serverId: bot.serverId,
          userId: bot.userId,
        });
      }
    });
  }

  static async list(serverId: number, actorId: number): Promise<IServerBot[]> {
    return (await this.listWithLimits(serverId, actorId)).bots;
  }

  static async listWithLimits(serverId: number, actorId: number) {
    return runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      const bots = await ServerBot.findAll({
        where: { serverId, deletedAt: null, ...(!authority.admin ? { createdBy: actorId } : {}) },
        order: [["id", "ASC"]],
        transaction,
      });
      const result: IServerBot[] = [];
      for (const bot of bots) result.push(await this.dto(bot, transaction));
      return {
        bots: result,
        limits: await this.limits(serverId, actorId, transaction),
      };
    });
  }

  /** Authorize before buffering an upload; linking repeats these checks after image processing. */
  static async checkManagementAuthority(serverId: number, actorId: number) {
    await runTransaction(async (transaction) => {
      await this.authority(serverId, actorId, transaction);
    });
  }

  static async checkManage(serverId: number, botId: number, actorId: number) {
    await runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      await this.ownedBot(serverId, botId, authority, transaction);
    });
  }

  /**
   * Whether a handle is free for a new bot, or for `botId` to take. Usernames
   * are already public, but only bot managers may ask here.
   */
  static async checkUsername(serverId: number, actorId: number, username: unknown, botId?: number) {
    const handle = validateUsername(username);
    return runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      const bot = botId === undefined ? null : await this.ownedBot(serverId, botId, authority, transaction);
      return { username: handle, available: !(await UserService.isUsernameTaken(handle, bot?.userId, transaction)) };
    });
  }

  /**
   * Change what the bot's profile shows. Checked like a person's own profile,
   * with pictures uploaded by the person making the change.
   */
  static async updateProfile(serverId: number, botId: number, actorId: number, input: unknown) {
    if (!input || typeof input !== "object" || Array.isArray(input)) invalid("Profile changes must be an object");
    const body = input as IServerBotProfileUpdate & Record<string, unknown>;
    if ("username" in body || "displayName" in body)
      invalid("Change the bot's name and handle in its settings, not its profile");
    if ("searchVisibility" in body) invalid("Search visibility can only be changed for your own account");
    if ("messagePolicy" in body) invalid("Who can message you can only be changed for your own account");
    const changes = await ProfileService.validate(body);
    const pictures: { icon?: number | null; banner?: number | null; background?: number | null } = {};
    for (const [field] of PROFILE_PICTURES) {
      const value = body[field];
      if (value === undefined) continue;
      if (value !== null && (!Number.isSafeInteger(value) || (value as number) <= 0)) invalid(`Invalid ${field} media`);
      pictures[field] = value;
    }
    if (!ProfileService.hasChanges(changes) && Object.keys(pictures).length === 0) invalid("No profile changes");
    return runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      const bot = await this.ownedBot(serverId, botId, authority, transaction);
      const user = await User.findByPk(bot.userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user?.isBot) notFound();
      for (const [field, mediaType] of PROFILE_PICTURES) {
        const mediaId = pictures[field];
        if (mediaId === undefined || mediaId === null || mediaId === user[field]) continue;
        const media = await Media.findOne({
          where: { id: mediaId, createdBy: actorId, mediaType, status: "pending" },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!media) invalid(`That ${field} upload is no longer available`);
      }
      await ProfileService.apply(bot.userId, changes, transaction);
      if (Object.keys(pictures).length > 0) await UserService.updateUserMedia(bot.userId, pictures, transaction);
      await this.audit(bot, actorId, "bot_update", transaction);
      this.announceProfileAfterCommit(bot, transaction);
      return { bot: await this.dto(bot, transaction) };
    });
  }

  static async uploadAvatar(serverId: number, botId: number, actorId: number, file: unknown, filename: unknown) {
    await this.checkManage(serverId, botId, actorId);
    const media = await this.storeAvatar(actorId, file, filename);
    try {
      return await this.setAvatar(serverId, botId, actorId, media.id);
    } catch (error) {
      await this.discardAvatar(media.id);
      throw error;
    }
  }

  /** A picture sent for a bot, checked and kept as an upload of whoever sent it, not yet shown anywhere. */
  static async storeAvatar(actorId: number, file: unknown, filename: unknown) {
    if (!Buffer.isBuffer(file) || file.length === 0) invalid("Upload an image using application/octet-stream");
    if (
      typeof filename !== "string" ||
      !filename.trim() ||
      filename.length > 255 ||
      /[\\/\u0000-\u001f\u007f]/.test(filename)
    )
      invalid("Provide a valid image filename");
    const buffer = file as Buffer;
    const name = filename as string;
    const extension = MediaService.getFileExtension(name) ?? "";
    if (!["png", "jpg", "jpeg", "gif", "webp", "avif"].includes(extension) || ProfileVideoService.looksLikeWebm(buffer))
      invalid("Bot avatars must be PNG, JPEG, GIF, WebP or AVIF images");
    if (!MediaService.getAllowedExtensions(MediaType.USER_ICON).includes(extension))
      invalid("This image format is disabled on this instance");
    return MediaService.createPendingMedia(actorId, MediaType.USER_ICON, buffer, name);
  }

  /** Let go of a picture kept by {@link storeAvatar} that no bot came to show. */
  static async discardAvatar(mediaId: number) {
    try {
      if (await Media.findOne({ where: { id: mediaId, status: "pending" }, attributes: ["id"] }))
        await MediaService.markMedia([mediaId], "removed");
    } catch {
      appLogger.warn("Unused bot avatar remains pending for cleanup", { mediaId });
    }
  }

  static async removeAvatar(serverId: number, botId: number, actorId: number) {
    return this.setAvatar(serverId, botId, actorId, null);
  }

  private static async setAvatar(serverId: number, botId: number, actorId: number, mediaId: number | null) {
    return runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      const bot = await this.ownedBot(serverId, botId, authority, transaction);
      const user = await User.findByPk(bot.userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user?.isBot) notFound();
      if (mediaId !== null) {
        const media = await Media.findOne({
          where: { id: mediaId, createdBy: actorId, mediaType: MediaType.USER_ICON, status: "pending" },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!media) invalid("That avatar upload is no longer available");
        await MediaService.markMedia([mediaId], "linked", transaction);
      }
      const previousIcon = user.icon;
      await user.update({ icon: mediaId }, { transaction });
      if (previousIcon && previousIcon !== mediaId)
        await MediaService.markMedia([previousIcon], "removed", transaction);
      await this.audit(bot, actorId, "bot_update", transaction);
      this.invalidateAfterCommit(bot, transaction);
      this.announceProfileAfterCommit(bot, transaction);
      return { bot: await this.dto(bot, transaction) };
    });
  }

  static async create(serverId: number, actorId: number, input: unknown) {
    const settings = this.validateInput(input, true);
    return runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      await this.validateGrant(authority, settings, transaction);
      const limits = await this.limits(serverId, actorId, transaction);
      if (limits.server.used >= limits.server.max)
        forbidden(
          `This server has reached its limit of ${limits.server.max} bots. Remove an unused bot before creating another.`,
        );
      if (limits.creator.used >= limits.creator.max)
        forbidden(
          `You have reached your limit of ${limits.creator.max} bots in this server. Remove an unused bot before creating another.`,
        );
      if (
        settings.username !== undefined &&
        (await UserService.isUsernameTaken(settings.username, undefined, transaction))
      )
        handleTaken();
      const username =
        settings.username ??
        (await UserService.allocateUsername(usernameFromName(settings.name) || "bot", transaction));
      const user = await User.create(
        { guid: generateGuid("user"), username, displayName: settings.name, instanceRole: "USER", isBot: true },
        { transaction },
      ).catch((error) => (error instanceof UniqueConstraintError ? handleTaken() : Promise.reject(error)));
      const { roleIds, username: _username, ...values } = settings;
      const bot = await ServerBot.create(
        { ...values, guid: generateGuid("bot"), serverId, userId: user.id, createdBy: actorId, authorizedBy: actorId },
        { transaction },
      );
      const member = await ServerMember.create({ serverId, userId: user.id }, { transaction });
      await ServerMemberRole.bulkCreate(
        roleIds.map((roleId) => ({ serverId, userId: user.id, serverMemberId: member.id, roleId })),
        { transaction },
      );
      const { token } = await TokenService.issue(
        user.id,
        "BOT",
        ConfigLibrary.getBotTokenSeconds(),
        undefined,
        { serverId },
        transaction,
      );
      await this.audit(bot, actorId, "bot_create", transaction);
      this.invalidateAfterCommit(bot, transaction, {
        event: SocketEventType.SERVER_MEMBER_JOINED,
        data: { serverId, member: member.toJSON(), user: UserService.transformToMinimal(user) },
      });
      return { bot: await this.dto(bot, transaction), token };
    });
  }

  static async update(serverId: number, botId: number, actorId: number, input: unknown) {
    const changes = this.validateInput(input, false);
    return runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      const bot = await this.ownedBot(serverId, botId, authority, transaction);
      await User.findByPk(bot.userId, { transaction, lock: transaction.LOCK.UPDATE });
      const reapprovesAccess =
        changes.roleIds !== undefined ||
        changes.serverPermissionMask !== undefined ||
        changes.channelPermissionMask !== undefined ||
        changes.enabled === true;
      const changesApprover = reapprovesAccess && bot.authorizedBy !== actorId;
      if (reapprovesAccess) {
        await this.validateGrant(
          authority,
          {
            name: bot.name,
            roleIds: await this.roleIds(bot, transaction),
            serverPermissionMask: bot.serverPermissionMask,
            channelPermissionMask: bot.channelPermissionMask,
            ...changes,
          },
          transaction,
        );
        if (!(await ServerMember.findOne({ where: { serverId, userId: bot.userId }, transaction })))
          forbidden("Removed bots cannot be re-enabled; create a new bot");
      }
      if (
        changes.username !== undefined &&
        (await UserService.isUsernameTaken(changes.username, bot.userId, transaction))
      )
        handleTaken();
      const { roleIds, username, ...values } = changes;
      if (roleIds) {
        const member = await ServerMember.findOne({ where: { serverId, userId: bot.userId }, transaction });
        await ServerMemberRole.destroy({ where: { serverId, userId: bot.userId }, transaction });
        await ServerMemberRole.bulkCreate(
          roleIds.map((roleId) => ({ serverId, userId: bot.userId, serverMemberId: member.id, roleId })),
          { transaction },
        );
      }
      await bot.update({ ...values, ...(reapprovesAccess ? { authorizedBy: actorId } : {}) }, { transaction });
      const identity = {
        ...(changes.name !== undefined ? { displayName: changes.name } : {}),
        ...(username !== undefined ? { username } : {}),
      };
      if (Object.keys(identity).length > 0) {
        await User.update(identity, { where: { id: bot.userId }, transaction }).catch((error) =>
          error instanceof UniqueConstraintError ? handleTaken() : Promise.reject(error),
        );
        this.announceProfileAfterCommit(bot, transaction);
      }
      // A former approver may still hold the secret. Transferring approval must
      // never make that credential usable under a different human's authority.
      if (changes.enabled === false || changesApprover) {
        await TokenService.revokeSessionsForUser(bot.userId, transaction);
        await UserToken.destroy({ where: { userId: bot.userId }, transaction });
      }
      await this.audit(bot, actorId, "bot_update", transaction);
      this.invalidateAfterCommit(bot, transaction);
      return { bot: await this.dto(bot, transaction) };
    });
  }

  static async rotate(serverId: number, botId: number, actorId: number) {
    return runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      const bot = await this.ownedBot(serverId, botId, authority, transaction);
      await User.findByPk(bot.userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!bot.enabled) invalid("Enable the bot before generating a token");
      if (!(await ServerMember.findOne({ where: { serverId, userId: bot.userId }, transaction })))
        forbidden("Removed bots cannot receive tokens");
      await this.validateGrant(
        authority,
        {
          name: bot.name,
          roleIds: await this.roleIds(bot, transaction),
          serverPermissionMask: bot.serverPermissionMask,
          channelPermissionMask: bot.channelPermissionMask,
        },
        transaction,
      );
      await bot.update({ authorizedBy: actorId }, { transaction });
      await TokenService.revokeSessionsForUser(bot.userId, transaction);
      await UserToken.destroy({ where: { userId: bot.userId }, transaction });
      const { token } = await TokenService.issue(
        bot.userId,
        "BOT",
        ConfigLibrary.getBotTokenSeconds(),
        undefined,
        { serverId },
        transaction,
      );
      await this.audit(bot, actorId, "bot_rotate", transaction);
      this.invalidateAfterCommit(bot, transaction);
      return { bot: await this.dto(bot, transaction), token };
    });
  }

  static async delete(serverId: number, botId: number, actorId: number) {
    return runTransaction(async (transaction) => {
      const authority = await this.authority(serverId, actorId, transaction);
      const bot = await this.ownedBot(serverId, botId, authority, transaction);
      await User.findByPk(bot.userId, { transaction, lock: transaction.LOCK.UPDATE });
      await TokenService.revokeSessionsForUser(bot.userId, transaction);
      await UserToken.destroy({ where: { userId: bot.userId }, transaction });
      await bot.update({ enabled: false, deletedAt: new Date() }, { transaction });
      await this.audit(bot, actorId, "bot_delete", transaction);
      await ServerMemberRole.destroy({ where: { serverId, userId: bot.userId }, transaction });
      await ServerMember.destroy({ where: { serverId, userId: bot.userId }, transaction });
      this.invalidateAfterCommit(bot, transaction, {
        event: SocketEventType.SERVER_MEMBER_LEFT,
        data: { serverId, userId: bot.userId },
      });
    });
  }
}
