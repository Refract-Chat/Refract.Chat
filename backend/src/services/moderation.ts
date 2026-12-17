import {
  ChannelType,
  MAX_BAN_HIDE_MESSAGES_SECONDS,
  MAX_BAN_SECONDS,
  MAX_NOTICE_LENGTH,
  MAX_BAN_NOTE_LENGTH,
  SocketEventType,
  type IErrorCode,
  type IModerationAction,
  type IModerationNotice,
  type IServerBan,
} from "@refract-chat/sdk";
import { Op } from "sequelize";

import database from "../../models";
import { USER_PUBLIC_ATTRIBUTES } from "../lib/userAttributes";
import PermissionService from "./permission";
import ServerMemberService from "./serverMember";
import SocketService from "./socket";
import LivekitRoomService from "./livekitRoom";
import UserService from "./user";
import AuditLogService from "./auditLog";
import MessageVisibilityService from "./messageVisibility";
import storage from "../redis/redis";

const { Server, ServerMember, ServerBan, ModerationNotice, Channel, User, Media } = database;

export class ModerationError extends Error {
  constructor(
    public code: IErrorCode,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** the longest a timeout can run: four weeks */
export const MAX_TIMEOUT_SECONDS = 28 * 24 * 60 * 60;
export { MAX_NOTICE_LENGTH, MAX_BAN_NOTE_LENGTH } from "@refract-chat/sdk";

/** a ban still in force: permanent, or not yet run out */
export const activeBanWhere = () => ({
  [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: new Date() } }],
});

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

function serializeNotice(notice: any): IModerationNotice {
  return {
    id: notice.id,
    action: notice.action,
    serverId: notice.serverId,
    serverName: notice.serverName,
    channelName: notice.channelName ?? null,
    message: notice.message,
    expiresAt: notice.expiresAt ? new Date(notice.expiresAt).toISOString() : null,
    createdAt: new Date(notice.createdAt).toISOString(),
  };
}

export default class ModerationService {
  /**
   * The rules every action shares: you act on someone else, in a server you are
   * both in, never on the owner, and only the owner acts on an admin.
   *
   * `allowed` answers whether the actor holds the permission this action needs.
   * The owner holds every permission, so it is not consulted for them.
   */
  private static async authorize(serverId: number, actorId: number, targetId: number, allowed: () => Promise<boolean>) {
    if (!isId(serverId) || !isId(targetId)) {
      throw new ModerationError("invalid_parameters", "Choose a member of this server.");
    }
    if (actorId === targetId) throw new ModerationError("invalid_parameters", "You cannot do that to yourself.");

    const server = await Server.findByPk(serverId);
    if (!server) throw new ModerationError("server_not_found", "Server not found.", 404);

    const [actorMember, targetMember] = await Promise.all([
      ServerMember.findOne({ where: { serverId, userId: actorId } }),
      ServerMember.findOne({ where: { serverId, userId: targetId } }),
    ]);
    if (!actorMember) throw new ModerationError("insufficient_permissions", "You are not in this server.", 403);
    if (!targetMember) throw new ModerationError("member_not_found", "They are no longer in this server.", 404);

    if (server.createdBy === targetId) {
      throw new ModerationError("insufficient_permissions", "The server owner cannot be moderated.", 403);
    }

    if (server.createdBy !== actorId) {
      if (!(await allowed())) {
        throw new ModerationError("insufficient_permissions", "You do not have permission to do that.", 403);
      }
      if (await PermissionService.checkUserHasServerPermission(serverId, targetId, "server_admin")) {
        throw new ModerationError("insufficient_permissions", "Only the server owner can moderate an admin.", 403);
      }
    }

    const target = await User.findByPk(targetId, { attributes: ["id", "guid", "username"] });
    return { server, targetMember, target };
  }

  /** null for no message; throws for one too long to deliver */
  private static cleanMessage(message: unknown): string | null {
    if (typeof message !== "string") return null;
    const trimmed = message.trim();
    if (!trimmed) return null;
    if (trimmed.length > MAX_NOTICE_LENGTH) {
      throw new ModerationError("invalid_parameters", `Keep the message under ${MAX_NOTICE_LENGTH} characters.`);
    }
    return trimmed;
  }

  /** store the moderator's message until it is acknowledged, and push it now in case they are online */
  private static async notify(
    userId: number,
    notice: {
      serverId: number;
      action: IModerationAction;
      serverName: string;
      channelName?: string | null;
      message: string | null;
      expiresAt?: Date | null;
    },
  ) {
    if (!notice.message) return;

    const created = await ModerationNotice.create({
      userId,
      serverId: notice.serverId,
      action: notice.action,
      serverName: notice.serverName,
      channelName: notice.channelName ?? null,
      message: notice.message,
      expiresAt: notice.expiresAt ?? null,
    });

    await SocketService.emitToUser(userId, SocketEventType.MODERATION_NOTICE, { notice: serializeNotice(created) });
  }

  /** take someone out of one call: through LiveKit, and by telling their client to leave */
  private static async removeFromCall(channelId: number, channelGuid: string, user: { id: number; guid: string }) {
    await LivekitRoomService.disconnectParticipant(channelGuid, user.guid, user.id, channelId);
  }

  /** take someone out of whatever call they are in within this server */
  private static async removeFromServerCalls(serverId: number, user: { id: number; guid: string }) {
    const live = await storage.channelLive.getServerChannelsLive(serverId);
    const channels = await Channel.findAll({ where: { serverId }, attributes: ["id", "guid"] });
    const tokens = await database.UserToken.findAll({ where: { userId: user.id, tokenType: "LIVEKIT" } });
    const pendingRooms = new Set<string>();
    for (const token of tokens) {
      try {
        pendingRooms.add(JSON.parse(token.deviceInfo || "{}").channelGuid);
      } catch {
        /* not JSON: no room recorded */
      }
    }
    let failure: unknown;
    for (const channel of channels) {
      if (
        !pendingRooms.has(channel.guid) &&
        !live.some((room) => room.channelId === channel.id && room.users?.some((person) => person.id === user.id))
      )
        continue;
      try {
        await this.removeFromCall(channel.id, channel.guid, user);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure) throw failure;
  }

  /**
   * Stop a member sending, reacting or joining voice for a while.
   *
   * They are taken out of any call in the server too, since connect and speak
   * are among what a timeout removes. Permission checks enforce the rest.
   */
  static async timeout(
    actorId: number,
    serverId: number,
    targetId: number,
    durationSeconds: unknown,
    message?: unknown,
  ) {
    if (!Number.isSafeInteger(durationSeconds) || (durationSeconds as number) <= 0) {
      throw new ModerationError("invalid_parameters", "Choose how long the timeout lasts.");
    }
    if ((durationSeconds as number) > MAX_TIMEOUT_SECONDS) {
      throw new ModerationError("invalid_parameters", "A timeout can last at most 28 days.");
    }
    const text = this.cleanMessage(message);

    const { server, targetMember, target } = await this.authorize(serverId, actorId, targetId, () =>
      PermissionService.checkUserHasAllServerPermissions(serverId, actorId, "timeout_members"),
    );

    const timeoutUntil = new Date(Date.now() + (durationSeconds as number) * 1000);
    await targetMember.update({ timeoutUntil });

    if (target) await this.removeFromServerCalls(serverId, target);

    await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED, {
      serverId,
      userId: targetId,
      timeoutUntil: timeoutUntil.toISOString(),
    });

    await this.notify(targetId, {
      serverId,
      action: "timeout",
      serverName: server.name,
      message: text,
      expiresAt: timeoutUntil,
    });

    await AuditLogService.record(
      serverId,
      actorId,
      "member_timeout",
      { type: "user", id: targetId, name: target?.username },
      { until: timeoutUntil.toISOString(), durationSeconds, ...(text ? { reason: text } : {}) },
    );

    return timeoutUntil;
  }

  static async removeTimeout(actorId: number, serverId: number, targetId: number) {
    const { targetMember, target } = await this.authorize(serverId, actorId, targetId, () =>
      PermissionService.checkUserHasAllServerPermissions(serverId, actorId, "timeout_members"),
    );

    await targetMember.update({ timeoutUntil: null });

    await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED, {
      serverId,
      userId: targetId,
      timeoutUntil: null,
    });

    await AuditLogService.record(serverId, actorId, "member_timeout_remove", {
      type: "user",
      id: targetId,
      name: target?.username,
    });
  }

  /** remove someone from a server voice call; unlike a ban, they may rejoin */
  static async disconnectFromVoice(actorId: number, channelId: number, targetId: number, message?: unknown) {
    const text = this.cleanMessage(message);

    const channel = isId(channelId) ? await Channel.findByPk(channelId) : null;
    if (!channel || channel.type !== ChannelType.SERVER_VOICE || !channel.serverId) {
      throw new ModerationError("channel_not_found", "Voice channel not found.", 404);
    }
    const serverId: number = channel.serverId;

    const { server, target } = await this.authorize(serverId, actorId, targetId, async () => {
      if (await PermissionService.checkUserHasServerPermission(serverId, actorId, "server_admin")) return true;
      return PermissionService.checkUserHasAllChannelPermissions(channelId, actorId, "view_channel", "move_members");
    });

    const live = await storage.channelLive.getChannelLive(channelId);
    if (!target || !live?.users.some((user) => user.id === targetId)) {
      throw new ModerationError("member_not_found", "They are no longer in that call.", 409);
    }

    await this.removeFromCall(channelId, channel.guid, target);

    await this.notify(targetId, {
      serverId,
      action: "voice_kick",
      serverName: server.name,
      channelName: channel.name,
      message: text,
    });
  }

  /**
   * The rules for banning, which unlike the other actions reach people who are
   * not members: anyone can be banned by user id, ahead of joining. The owner
   * cannot be, and only the owner bans an admin who is a member.
   */
  private static async authorizeBan(serverId: number, actorId: number, targetId: number) {
    if (!isId(serverId) || !isId(targetId)) {
      throw new ModerationError("invalid_parameters", "Choose someone to ban.");
    }
    if (actorId === targetId) throw new ModerationError("invalid_parameters", "You cannot ban yourself.");

    const server = await Server.findByPk(serverId);
    if (!server) throw new ModerationError("server_not_found", "Server not found.", 404);

    const [actorMember, targetMember, target] = await Promise.all([
      ServerMember.findOne({ where: { serverId, userId: actorId } }),
      ServerMember.findOne({ where: { serverId, userId: targetId } }),
      User.findByPk(targetId, { attributes: ["id", "guid", "username"] }),
    ]);
    if (!actorMember) throw new ModerationError("insufficient_permissions", "You are not in this server.", 403);
    if (!target) throw new ModerationError("user_not_found", "Nobody has that user ID.", 404);
    if (server.createdBy === targetId) {
      throw new ModerationError("insufficient_permissions", "The server owner cannot be banned.", 403);
    }

    if (server.createdBy !== actorId) {
      if (!(await PermissionService.checkUserHasAllServerPermissions(serverId, actorId, "ban_members"))) {
        throw new ModerationError("insufficient_permissions", "You do not have permission to do that.", 403);
      }
      if (targetMember && (await PermissionService.checkUserHasServerPermission(serverId, targetId, "server_admin"))) {
        throw new ModerationError("insufficient_permissions", "Only the server owner can ban an admin.", 403);
      }
    }
    return { server, targetMember, target };
  }

  /** a whole number of seconds from `min` to `max`, or null when not given */
  private static readSeconds(value: unknown, min: number, max: number, problem: string): number | null {
    if (value === undefined || value === null || value === 0) return null;
    if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
      throw new ModerationError("invalid_parameters", problem);
    }
    return value as number;
  }

  /**
   * Ban someone: a member is removed, and nobody banned can join or be invited
   * until the ban is lifted or, for a temporary one, runs out.
   *
   * `message` goes to a member as a notice and is kept as the ban's reason.
   * `note` is for the other moderators and never reaches them.
   * `hideMessagesSeconds` also hides what they said in the server's channels
   * over that long, or all of it for "all". Hidden messages stay in the log,
   * collapsed, for anyone to reveal - nothing is deleted.
   */
  static async ban(
    actorId: number,
    serverId: number,
    targetId: number,
    options: { message?: unknown; note?: unknown; durationSeconds?: unknown; hideMessagesSeconds?: unknown } = {},
  ): Promise<{ expiresAt: Date | null; hiddenMessages: number }> {
    const text = this.cleanMessage(options.message);
    const noteText = this.cleanNote(options.note);
    const duration = this.readSeconds(
      options.durationSeconds,
      60,
      MAX_BAN_SECONDS,
      "A temporary ban lasts from a minute to a year.",
    );
    const hideAll = options.hideMessagesSeconds === "all";
    const hideSeconds = hideAll
      ? null
      : this.readSeconds(
          options.hideMessagesSeconds,
          1,
          MAX_BAN_HIDE_MESSAGES_SECONDS,
          'Messages can be hidden from up to 30 days back, or "all" of them.',
        );

    const { server, targetMember, target } = await this.authorizeBan(serverId, actorId, targetId);

    const expiresAt = duration ? new Date(Date.now() + duration * 1000) : null;
    const noteFields = noteText
      ? { note: noteText, noteUpdatedBy: actorId, noteUpdatedAt: new Date() }
      : { note: null, noteUpdatedBy: null, noteUpdatedAt: null };
    const fields = { bannedBy: actorId, reason: text, expiresAt, ...noteFields };
    const [ban, created] = await ServerBan.findOrCreate({
      where: { serverId, userId: targetId },
      defaults: { serverId, userId: targetId, ...fields },
    });
    if (!created) await ban.update(fields);

    const hiddenMessages =
      hideAll || hideSeconds
        ? await MessageVisibilityService.hideInServer(
            serverId,
            targetId,
            "ban",
            hideAll ? null : new Date(Date.now() - hideSeconds! * 1000),
          )
        : 0;

    if (targetMember) {
      await ServerMemberService.removeMember(serverId, targetId);

      // the same events a kick sends, so every client drops them - the banned
      // user's own client included, which drops the server
      await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_LEFT, { serverId, userId: targetId });
      await SocketService.emitToUser(targetId, SocketEventType.SERVER_MEMBER_LEFT, { serverId, userId: targetId });

      // someone who was never in the server is not told about it
      await this.notify(targetId, { serverId, action: "ban", serverName: server.name, message: text, expiresAt });
    }

    await AuditLogService.record(
      serverId,
      actorId,
      "member_ban",
      { type: "user", id: targetId, name: target.username },
      {
        ...(text ? { reason: text } : {}),
        ...(expiresAt ? { expiresAt: expiresAt.toISOString(), durationSeconds: duration } : { permanent: true }),
        ...(hiddenMessages ? { hiddenMessages } : {}),
        ...(targetMember ? {} : { wasMember: false }),
      },
    );

    return { expiresAt, hiddenMessages };
  }

  /** banned now: a ban exists and, if temporary, has not run out */
  static async isBanned(serverId: number, userId: number): Promise<boolean> {
    return (await ServerBan.count({ where: { serverId, userId, ...activeBanWhere() } })) > 0;
  }

  /**
   * Who may see and lift a server's bans: its members with `ban_members`,
   * which the owner and admins hold.
   *
   * Lifting a ban has none of the target rules banning has. The person is no
   * longer a member, so there is no rank of theirs to compare against, and a
   * ban that only its author could lift would outlive them.
   */
  private static async authorizeBans(serverId: number, actorId: number) {
    if (!isId(serverId)) throw new ModerationError("invalid_server_id", "Choose a server.");
    const server = await Server.findByPk(serverId, { attributes: ["id"] });
    if (!server) throw new ModerationError("server_not_found", "Server not found.", 404);

    const member = await ServerMember.findOne({ where: { serverId, userId: actorId }, attributes: ["id"] });
    if (!member || !(await PermissionService.checkUserHasAllServerPermissions(serverId, actorId, "ban_members"))) {
      throw new ModerationError("insufficient_permissions", "You do not have permission to manage bans here.", 403);
    }
  }

  private static banIncludes() {
    const person = (as: string) => ({
      model: User,
      as,
      attributes: USER_PUBLIC_ATTRIBUTES,
      include: [
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });
    return [person("user"), person("banner"), person("noteAuthor")];
  }

  private static serializeBan(ban: any): IServerBan {
    return {
      serverId: ban.serverId,
      userId: ban.userId,
      user: UserService.transformToMinimal(ban.user),
      bannedBy: UserService.transformToMinimal(ban.banner),
      reason: ban.reason ?? null,
      note: ban.note ?? null,
      noteUpdatedBy: UserService.transformToMinimal(ban.noteAuthor),
      noteUpdatedAt: ban.noteUpdatedAt ? new Date(ban.noteUpdatedAt).toISOString() : null,
      expiresAt: ban.expiresAt ? new Date(ban.expiresAt).toISOString() : null,
      createdAt: new Date(ban.createdAt).toISOString(),
    };
  }

  /** null for no note; throws for one too long to keep */
  private static cleanNote(note: unknown): string | null {
    if (note === undefined || note === null) return null;
    if (typeof note !== "string") throw new ModerationError("invalid_parameters", "A note must be text.");
    const trimmed = note.trim();
    if (!trimmed) return null;
    if (trimmed.length > MAX_BAN_NOTE_LENGTH) {
      throw new ModerationError("invalid_parameters", `Keep the note under ${MAX_BAN_NOTE_LENGTH} characters.`);
    }
    return trimmed;
  }

  /**
   * everyone banned from a server, most recently banned first. Temporary bans
   * that have run out are cleared away here rather than listed.
   */
  static async listBans(actorId: number, serverId: number): Promise<IServerBan[]> {
    await this.authorizeBans(serverId, actorId);
    await ServerBan.destroy({ where: { serverId, expiresAt: { [Op.lte]: new Date() } } });
    const bans = await ServerBan.findAll({
      where: { serverId },
      include: this.banIncludes(),
      order: [
        ["createdAt", "DESC"],
        ["id", "DESC"],
      ],
    });
    return bans.map((ban) => this.serializeBan(ban));
  }

  /**
   * Lift a ban. They can be invited again; nothing adds them back by itself.
   * With `unhideMessages`, what was hidden when they were banned shows again;
   * otherwise it stays hidden.
   */
  static async unban(actorId: number, serverId: number, targetId: number, options: { unhideMessages?: boolean } = {}) {
    await this.authorizeBans(serverId, actorId);
    if (!isId(targetId)) throw new ModerationError("invalid_user_id", "Choose someone who is banned.");

    const removed = await ServerBan.destroy({ where: { serverId, userId: targetId } });
    if (!removed) throw new ModerationError("ban_not_found", "They are not banned from this server.", 404);

    const shownAgain = options.unhideMessages
      ? await MessageVisibilityService.unhideInServer(serverId, targetId, "ban")
      : 0;

    const target = await User.findByPk(targetId, { attributes: ["id", "username"] });
    await AuditLogService.record(
      serverId,
      actorId,
      "member_unban",
      { type: "user", id: targetId, name: target?.username },
      shownAgain ? { unhiddenMessages: shownAgain } : null,
    );
  }

  /** replace the moderators' note on a ban; an empty note clears it */
  static async updateBanNote(actorId: number, serverId: number, targetId: number, note: unknown): Promise<IServerBan> {
    await this.authorizeBans(serverId, actorId);
    if (!isId(targetId)) throw new ModerationError("invalid_user_id", "Choose someone who is banned.");
    if (note !== null && typeof note !== "string") {
      throw new ModerationError("invalid_parameters", "A note must be text, or null to clear it.");
    }
    const text = this.cleanNote(note);

    const ban = await ServerBan.findOne({ where: { serverId, userId: targetId } });
    if (!ban) throw new ModerationError("ban_not_found", "They are not banned from this server.", 404);

    await ban.update(
      text
        ? { note: text, noteUpdatedBy: actorId, noteUpdatedAt: new Date() }
        : { note: null, noteUpdatedBy: null, noteUpdatedAt: null },
    );

    const updated = await ServerBan.findByPk(ban.id, { include: this.banIncludes() });
    await AuditLogService.record(
      serverId,
      actorId,
      "ban_note_update",
      { type: "user", id: targetId, name: updated?.user?.username },
      { cleared: !text },
    );
    return this.serializeBan(updated);
  }

  /** notices the user has not acknowledged, oldest first */
  static async listNotices(userId: number): Promise<IModerationNotice[]> {
    const notices = await ModerationNotice.findAll({
      where: { userId, acknowledgedAt: { [Op.is]: null } },
      order: [
        ["createdAt", "ASC"],
        ["id", "ASC"],
      ],
    });
    return notices.map(serializeNotice);
  }

  /** false when this user had no such unread notice */
  static async acknowledgeNotice(userId: number, noticeId: number): Promise<boolean> {
    if (!isId(noticeId)) return false;
    const [updated] = await ModerationNotice.update(
      { acknowledgedAt: new Date() },
      { where: { id: noticeId, userId, acknowledgedAt: { [Op.is]: null } } },
    );
    return updated > 0;
  }
}
