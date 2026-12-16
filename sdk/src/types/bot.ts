import type { IApiResponse } from "./api.response.js";
import type { IMedia, IProfileUpdate } from "./api.base.js";
import type { IChannelType } from "./const.js";

export type ServerBotStatus = "active" | "disabled" | "suspended" | "expired" | "missing_token";

/** Safe bot metadata. Tokens are only returned when issued or rotated. */
export interface IServerBot {
  id: number;
  userId: number;
  /** the bot's account, as routes that name a person take it */
  userGuid: string;
  serverId: number;
  name: string;
  /** The bot's @handle: a username, unique on this instance like anyone's. */
  username: string;
  description: string | null;
  roleIds: number[];
  /** Hexadecimal permission ceilings, intersected with the bot's current roles. */
  serverPermissionMask: string;
  channelPermissionMask: string;
  enabled: boolean;
  createdBy: number;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  status: ServerBotStatus;
  statusReason: string | null;
  authorizedBy: number;
  authorizedByName: string | null;
  icon: IMedia | null;
}

export interface ICreateServerBot {
  name: string;
  /** The bot's @handle. Made from the name, numbered if taken, when left out. */
  username?: string;
  description?: string | null;
  roleIds: number[];
  serverPermissionMask: string;
  channelPermissionMask: string;
}

export type IUpdateServerBot = Partial<ICreateServerBot> & { enabled?: boolean };

/**
 * What a bot's profile shows, set by the people who manage it. Its name and
 * handle are bot settings (`IUpdateServerBot`). Pictures are pending media ids
 * the caller uploaded with `api.media.uploadMediaFile`; null removes one.
 */
export type IServerBotProfileUpdate = Omit<
  IProfileUpdate,
  "username" | "displayName" | "searchVisibility" | "messagePolicy"
>;
export interface IServerBotLimits {
  server: { used: number; max: number };
  creator: { used: number; max: number };
}
export type IServerBotPreviewInput = Pick<
  ICreateServerBot,
  "roleIds" | "serverPermissionMask" | "channelPermissionMask"
>;
export interface IServerBotPreview {
  serverPermissionMask: string;
  channels: Array<{ id: number; name: string | null; type: IChannelType; permissions: string }>;
}
export interface IServerBotPreviewResponse extends IApiResponse {
  preview: IServerBotPreview;
}
export interface IServerBotsResponse extends IApiResponse {
  bots: IServerBot[];
  limits: IServerBotLimits;
}
/** Whether a handle is free for a bot. Saving checks again. */
export interface IServerBotUsernameResponse extends IApiResponse {
  username: string;
  available: boolean;
}
export interface IServerBotResponse extends IApiResponse {
  bot: IServerBot;
}
/** Treat token as a secret. It cannot be retrieved again. */
export interface IServerBotTokenResponse extends IServerBotResponse {
  token: string;
}
