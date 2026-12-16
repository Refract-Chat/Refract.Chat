import {
  MAX_MUTE_SECONDS,
  NOTIFICATION_LEVELS,
  isMuteActive,
  type IChannelNotificationSetting,
  type IErrorCode,
  type IServerNotificationSetting,
  type NotificationLevel,
} from "@refract-chat/sdk";

import { Op } from "sequelize";

import database from "../../models";
import PermissionService from "./permission";

const { UserNotificationSetting, ServerMember, Channel } = database;

/** the channelId a server's own settings are stored under */
const SERVER_ROW = 0;

export class NotificationSettingError extends Error {
  constructor(
    public code: IErrorCode,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

interface IMuteChange {
  muted?: unknown;
  muteDurationSeconds?: unknown;
}

export interface IServerNotificationChange extends IMuteChange {
  level?: unknown;
  suppressEveryone?: unknown;
  suppressRoles?: unknown;
}

export interface IChannelNotificationChange extends IMuteChange {
  level?: unknown;
}

/** every setting a user holds, keyed for lookup; only ones away from their defaults */
export interface IUserNotificationSettings {
  servers: Map<number, IServerNotificationSetting>;
  channels: Map<number, IChannelNotificationSetting>;
}

const toIso = (value: unknown): string | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value as string);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/** a mute as it stands now: one that has run out reads as off */
const currentMute = (row: any, now: number) => {
  const mutedUntil = toIso(row?.mutedUntil);
  const muted = isMuteActive({ muted: !!row?.muted, mutedUntil }, now);
  return { muted, mutedUntil: muted ? mutedUntil : null };
};

function serializeServer(serverId: number, row: any, now = Date.now()): IServerNotificationSetting {
  return {
    serverId,
    ...currentMute(row, now),
    level: (row?.level as NotificationLevel | null) ?? "all",
    suppressEveryone: !!row?.suppressEveryone,
    suppressRoles: !!row?.suppressRoles,
  };
}

function serializeChannel(
  channelId: number,
  serverId: number,
  row: any,
  now = Date.now(),
): IChannelNotificationSetting {
  return {
    channelId,
    serverId,
    ...currentMute(row, now),
    level: (row?.level as NotificationLevel | null) ?? null,
  };
}

const isDefaultServer = (setting: IServerNotificationSetting) =>
  !setting.muted && setting.level === "all" && !setting.suppressEveryone && !setting.suppressRoles;

const isDefaultChannel = (setting: IChannelNotificationSetting) => !setting.muted && setting.level === null;

const invalid = (message: string) => new NotificationSettingError("invalid_parameters", message);

/**
 * Where a mute leaves a row: on until `muteDurationSeconds` runs out, on until
 * turned off when no duration is given, or off. The end is worked out here so
 * a client's clock cannot shorten or lengthen it.
 */
function applyMute(row: any, change: IMuteChange, now: number) {
  if (change.muteDurationSeconds !== undefined && change.muted !== true) {
    throw invalid("muteDurationSeconds goes with muted: true");
  }
  if (change.muted === undefined) return;
  if (typeof change.muted !== "boolean") throw invalid("muted must be true or false");

  if (!change.muted) {
    row.muted = false;
    row.mutedUntil = null;
    return;
  }

  const seconds = change.muteDurationSeconds;
  if (seconds !== undefined && seconds !== null) {
    if (!Number.isSafeInteger(seconds) || (seconds as number) <= 0 || (seconds as number) > MAX_MUTE_SECONDS) {
      throw invalid(`muteDurationSeconds must be a whole number of seconds up to ${MAX_MUTE_SECONDS}`);
    }
  }
  row.muted = true;
  row.mutedUntil = seconds ? new Date(now + (seconds as number) * 1000) : null;
}

function readLevel(value: unknown, allowNull: boolean): NotificationLevel | null {
  if (value === null && allowNull) return null;
  if (typeof value === "string" && (NOTIFICATION_LEVELS as readonly string[]).includes(value)) {
    return value as NotificationLevel;
  }
  throw invalid(`level must be one of ${NOTIFICATION_LEVELS.join(", ")}${allowNull ? ", or null" : ""}`);
}

function readFlag(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw invalid(`${name} must be true or false`);
  return value;
}

/**
 * One user's notification settings for servers and their channels.
 *
 * Stored only while away from their defaults, like per-peer settings: the
 * table grows with what people change, not with how many servers they are in.
 * Enforcement is split. The unread counts apply mutes and suppression here on
 * the server; popups and desktop notifications are raised by the client, which
 * applies the same rules through the SDK's `shouldNotifyForServerMessage`.
 */
export default class NotificationSettingService {
  static async listForUser(userId: number, now = Date.now()) {
    const settings = await this.loadForUser(userId, now);
    return { servers: Array.from(settings.servers.values()), channels: Array.from(settings.channels.values()) };
  }

  /** a user's settings, keyed by server and by channel, with expired mutes read as off */
  static async loadForUser(userId: number, now = Date.now()): Promise<IUserNotificationSettings> {
    const rows = await UserNotificationSetting.findAll({ where: { userId } });
    const servers = new Map<number, IServerNotificationSetting>();
    const channels = new Map<number, IChannelNotificationSetting>();

    for (const row of rows) {
      if (row.channelId === SERVER_ROW) {
        const setting = serializeServer(row.serverId, row, now);
        if (!isDefaultServer(setting)) servers.set(row.serverId, setting);
      } else {
        const setting = serializeChannel(row.channelId, row.serverId, row, now);
        if (!isDefaultChannel(setting)) channels.set(row.channelId, setting);
      }
    }
    return { servers, channels };
  }

  /**
   * Many users' settings for one server channel, for deciding whom a message
   * there notifies. Someone missing from the map holds the defaults.
   */
  static async loadForChannel(
    userIds: number[],
    serverId: number,
    channelId: number,
    now = Date.now(),
  ): Promise<Map<number, { server: IServerNotificationSetting | null; channel: IChannelNotificationSetting | null }>> {
    const settings = new Map<
      number,
      { server: IServerNotificationSetting | null; channel: IChannelNotificationSetting | null }
    >();
    if (userIds.length === 0) return settings;
    const rows = await UserNotificationSetting.findAll({
      where: { userId: { [Op.in]: userIds }, serverId, channelId: { [Op.in]: [SERVER_ROW, channelId] } },
    });
    for (const row of rows) {
      const entry = settings.get(row.userId) ?? { server: null, channel: null };
      if (row.channelId === SERVER_ROW) entry.server = serializeServer(serverId, row, now);
      else entry.channel = serializeChannel(channelId, serverId, row, now);
      settings.set(row.userId, entry);
    }
    return settings;
  }

  static async updateServer(
    userId: number,
    serverId: number,
    change: IServerNotificationChange,
    now = Date.now(),
  ): Promise<IServerNotificationSetting> {
    if (!Number.isSafeInteger(serverId) || serverId <= 0) throw invalid("invalid server id");
    const nothing = ["muted", "muteDurationSeconds", "level", "suppressEveryone", "suppressRoles"].every(
      (key) => change[key] === undefined,
    );
    if (nothing) throw invalid("nothing to update");

    const member = await ServerMember.findOne({ where: { serverId, userId }, attributes: ["id"] });
    if (!member) throw new NotificationSettingError("not_a_member", "You are not in this server.", 404);

    const where = { userId, serverId, channelId: SERVER_ROW };
    const existing = await UserNotificationSetting.findOne({ where });
    const next = {
      muted: !!existing?.muted,
      mutedUntil: existing?.mutedUntil ?? null,
      level: existing?.level ?? null,
      suppressEveryone: !!existing?.suppressEveryone,
      suppressRoles: !!existing?.suppressRoles,
    };

    // everything is checked before anything is written
    applyMute(next, change, now);
    if (change.level !== undefined) {
      const level = readLevel(change.level, false);
      // "all" is the default, so storing it would keep a row alive for nothing
      next.level = level === "all" ? null : level;
    }
    if (change.suppressEveryone !== undefined) {
      next.suppressEveryone = readFlag(change.suppressEveryone, "suppressEveryone");
    }
    if (change.suppressRoles !== undefined) next.suppressRoles = readFlag(change.suppressRoles, "suppressRoles");

    const setting = serializeServer(serverId, next, now);
    await this.store(where, existing, next, isDefaultServer(setting));
    return setting;
  }

  static async updateChannel(
    userId: number,
    channelId: number,
    change: IChannelNotificationChange,
    now = Date.now(),
  ): Promise<IChannelNotificationSetting> {
    if (!Number.isSafeInteger(channelId) || channelId <= 0) throw invalid("invalid channel id");
    if (["muted", "muteDurationSeconds", "level"].every((key) => change[key] === undefined)) {
      throw invalid("nothing to update");
    }

    // a channel you cannot see is one that does not exist, as everywhere else
    const channel = await Channel.findByPk(channelId, { attributes: ["id", "serverId"] });
    const visible =
      !!channel?.serverId &&
      (await PermissionService.checkUserHasAllChannelPermissions(channelId, userId, "view_channel"));
    if (!channel || !visible) {
      throw new NotificationSettingError("channel_not_found", "Channel not found.", 404);
    }

    const serverId: number = channel.serverId;
    const where = { userId, serverId, channelId };
    const existing = await UserNotificationSetting.findOne({ where });
    const next = {
      muted: !!existing?.muted,
      mutedUntil: existing?.mutedUntil ?? null,
      level: existing?.level ?? null,
    };

    applyMute(next, change, now);
    if (change.level !== undefined) next.level = readLevel(change.level, true);

    const setting = serializeChannel(channelId, serverId, next, now);
    await this.store(where, existing, next, isDefaultChannel(setting));
    return setting;
  }

  /** drop what a user set for a server and its channels, when they leave it */
  static async forgetServer(userId: number, serverId: number, transaction?: any) {
    await UserNotificationSetting.destroy({ where: { userId, serverId }, transaction });
  }

  /** drop everyone's settings for a server that is being deleted */
  static async deleteForServer(serverId: number, transaction?: any) {
    await UserNotificationSetting.destroy({ where: { serverId }, transaction });
  }

  static async deleteForChannel(channelId: number, transaction?: any) {
    if (!Number.isSafeInteger(channelId) || channelId <= 0) return;
    await UserNotificationSetting.destroy({ where: { channelId }, transaction });
  }

  /**
   * Write a setting, or remove its row once everything is back at its default.
   * Two first changes at once both find no row; the loser of the insert updates
   * the winner's row instead of failing.
   */
  private static async store(where: Record<string, number>, existing: any, next: object, isDefault: boolean) {
    if (isDefault) {
      await UserNotificationSetting.destroy({ where });
      return;
    }
    if (existing) {
      await existing.update(next);
      return;
    }
    try {
      await UserNotificationSetting.create({ ...where, ...next });
    } catch (error: any) {
      if (error?.name !== "SequelizeUniqueConstraintError") throw error;
      await UserNotificationSetting.update(next, { where });
    }
  }
}
