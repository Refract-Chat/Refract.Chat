import type { RESTClient } from "../client.js";
import type {
  IApiResponse,
  ICreateServerBot,
  IUpdateServerBot,
  IServerBotsResponse,
  IServerBotResponse,
  IServerBotTokenResponse,
  IServerBotPreviewInput,
  IServerBotPreviewResponse,
  IServerBotProfileUpdate,
  IServerBotUsernameResponse,
} from "../types/index.js";
import { binaryUploadBody, BINARY_UPLOAD_CONTENT_TYPE } from "../upload.js";

/** Manage server bot identities using a human session with Create bots permission. */
export class BotEndpoint {
  constructor(private client: RESTClient) {}

  async list(serverId: number): Promise<IServerBotsResponse> {
    return this.client.get<IServerBotsResponse>(`/server/${serverId}/bots`);
  }

  async create(serverId: number, input: ICreateServerBot): Promise<IServerBotTokenResponse> {
    return this.client.post<IServerBotTokenResponse>(`/server/${serverId}/bots`, input);
  }

  /** Authoritative current grants in channels visible to the approving human. */
  async preview(serverId: number, input: IServerBotPreviewInput): Promise<IServerBotPreviewResponse> {
    return this.client.post<IServerBotPreviewResponse>(`/server/${serverId}/bots/preview`, input);
  }

  /**
   * Whether `username` is free to be a bot's handle. Pass `botId` when renaming
   * that bot, so its own handle counts as free.
   */
  async checkUsername(serverId: number, username: string, botId?: number): Promise<IServerBotUsernameResponse> {
    return this.client.get<IServerBotUsernameResponse>(`/server/${serverId}/bots/username`, {
      params: { username, ...(botId !== undefined ? { botId } : {}) },
    });
  }

  /** Change what the bot's profile shows. Fields left out are unchanged; null clears one. */
  async updateProfile(serverId: number, botId: number, profile: IServerBotProfileUpdate): Promise<IServerBotResponse> {
    return this.client.patch<IServerBotResponse>(`/server/${serverId}/bots/${botId}/profile`, profile);
  }

  async uploadAvatar(serverId: number, botId: number, file: Blob, filename: string): Promise<IServerBotResponse> {
    return this.client.post<IServerBotResponse>(`/server/${serverId}/bots/${botId}/avatar`, binaryUploadBody(file), {
      headers: { "Content-Type": BINARY_UPLOAD_CONTENT_TYPE },
      transformRequest: [(data) => data],
      params: { filename },
    });
  }

  async removeAvatar(serverId: number, botId: number): Promise<IServerBotResponse> {
    return this.client.delete<IServerBotResponse>(`/server/${serverId}/bots/${botId}/avatar`);
  }

  async update(serverId: number, botId: number, input: IUpdateServerBot): Promise<IServerBotResponse> {
    return this.client.patch<IServerBotResponse>(`/server/${serverId}/bots/${botId}`, input);
  }

  /** Invalidates the previous token immediately; the bot's identity is preserved. */
  async rotateToken(serverId: number, botId: number): Promise<IServerBotTokenResponse> {
    return this.client.post<IServerBotTokenResponse>(`/server/${serverId}/bots/${botId}/rotate-token`, {});
  }

  async remove(serverId: number, botId: number): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/server/${serverId}/bots/${botId}`);
  }
}
