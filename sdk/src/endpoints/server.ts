import { RESTClient } from "../client.js";
import {
  IUserServersResponse,
  ICreateServerResponse,
  ISingleServerResponse,
  IServerChannelsResponse,
  ILeaveServerResponse,
  IInvitableServersResponse,
  ICreateChannelResponse,
  ISendMessageResponse,
  IUpdateServerResponse,
  IKickServerMemberResponse,
  IDeleteServerResponse,
  IApiResponse,
  ISetNicknameResponse,
  IServerInviteLinkResponse,
  IServerInviteLinksResponse,
  IInviteLinkPreviewResponse,
  IJoinInviteLinkResponse,
  IAuditLogResponse,
  AuditLogAction,
} from "../types/index.js";
import { INVITE_LINK_SECONDS, inviteLinkUrl } from "../serverInvites.js";

export class ServerEndpoint {
  constructor(private client: RESTClient) {}

  async getUserServers(): Promise<IUserServersResponse> {
    return this.client.get<IUserServersResponse>("/server/list");
  }

  async createServer(params: { name: string; description?: string; color?: string }): Promise<ICreateServerResponse> {
    return this.client.post<ICreateServerResponse>("/server", params);
  }

  async getServer(serverId: number): Promise<ISingleServerResponse> {
    return this.client.get<ISingleServerResponse>(`/server/${serverId}`);
  }

  async updateServer(
    serverId: number,
    params: {
      name?: string;
      description?: string | null;
      color?: string | null;
      icon?: number | null;
      banner?: number | null;
      afkTimeoutSeconds?: number;
      /** One text channel belonging to this server, or null to disable welcome messages. */
      welcomeChannelId?: number | null;
      /** Enable this server's single shared calendar. Disabled by default. */
      calendarsEnabled?: boolean;
    },
  ): Promise<IUpdateServerResponse> {
    return this.client.patch<IUpdateServerResponse>(`/server/${serverId}`, params);
  }

  async getServerChannels(serverId: number): Promise<IServerChannelsResponse> {
    return this.client.get<IServerChannelsResponse>(`/channel/server/${serverId}`);
  }

  /** the owner cannot leave; they delete the server instead */
  async leaveServer(serverId: number): Promise<ILeaveServerResponse> {
    return this.client.delete<ILeaveServerResponse>(`/server/${serverId}/leave`);
  }

  /**
   * Delete a server and everything in it: channels, messages, roles, members,
   * bans and invites. Only its owner (or an instance admin) can, and there is
   * no undo.
   */
  async deleteServer(serverId: number): Promise<IDeleteServerResponse> {
    return this.client.delete<IDeleteServerResponse>(`/server/${serverId}`);
  }

  /**
   * Hand the server to another member. Only the owner can; they keep the Admin
   * role, and can then leave without the server going with them.
   */
  async transferOwnership(serverId: number, userGuid: string): Promise<IApiResponse> {
    return this.client.post<IApiResponse>(`/server/${serverId}/transfer`, { userGuid });
  }

  /** set a member's nickname here, or null to go back to their username */
  async setNickname(serverId: number, userGuid: string, nickname: string | null): Promise<ISetNicknameResponse> {
    return this.client.patch<ISetNicknameResponse>(`/server/${serverId}/members/${encodeURIComponent(userGuid)}`, {
      nickname,
    });
  }

  /**
   * Make a link anyone signed in can join with. `expiresInSeconds` null never
   * expires; `maxUses` null has no limit.
   */
  async createInviteLink(
    serverId: number,
    params: { expiresInSeconds: number | null; maxUses: number | null },
  ): Promise<IServerInviteLinkResponse> {
    return this.client.post<IServerInviteLinkResponse>(`/server/${serverId}/invite-links`, params);
  }

  /** links still usable: everyone's with manage_invites, otherwise your own */
  async listInviteLinks(serverId: number): Promise<IServerInviteLinksResponse> {
    return this.client.get<IServerInviteLinksResponse>(`/server/${serverId}/invite-links`);
  }

  async revokeInviteLink(serverId: number, code: string): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/server/${serverId}/invite-links/${encodeURIComponent(code)}`);
  }

  /** what an invite link leads to, before joining */
  /** `instance` is the domain of another instance whose server the invite is to; omit it for this one */
  async getInviteLink(code: string, instance?: string | null): Promise<IInviteLinkPreviewResponse> {
    const query = instance ? `?instance=${encodeURIComponent(instance)}` : "";
    return this.client.get<IInviteLinkPreviewResponse>(`/server/invite-links/${encodeURIComponent(code)}${query}`);
  }

  /** joining a server on another instance (`instance`) keeps a copy of it on this one */
  async joinWithInviteLink(code: string, instance?: string | null): Promise<IJoinInviteLinkResponse> {
    return this.client.post<IJoinInviteLinkResponse>(
      `/server/invite-links/${encodeURIComponent(code)}/join`,
      instance ? { instance } : {},
    );
  }

  /** newest first; pass the last entry's id as `before` for the next page */
  async getAuditLog(
    serverId: number,
    params: { before?: number; limit?: number; action?: AuditLogAction; actorId?: number } = {},
  ): Promise<IAuditLogResponse> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) query.set(key, String(value));
    }
    const suffix = query.toString() ? `?${query}` : "";
    return this.client.get<IAuditLogResponse>(`/server/${serverId}/audit-log${suffix}`);
  }

  async kickMember(serverId: number, userGuid: string): Promise<IKickServerMemberResponse> {
    return this.client.delete<IKickServerMemberResponse>(`/server/${serverId}/members/${encodeURIComponent(userGuid)}`);
  }

  /** servers you could invite a friend to, and those they are banned from */
  async getInvitableServers(userGuid: string): Promise<IInvitableServersResponse> {
    return this.client.get<IInvitableServersResponse>(`/server/invitable/${encodeURIComponent(userGuid)}`);
  }

  /**
   * Invite a friend: a direct message with a new link that lets one person in.
   * `siteUrl` is the address of the instance the server is on, where the link opens.
   */
  async sendInvite(serverId: number, userGuid: string, siteUrl: string): Promise<ISendMessageResponse> {
    // first, so that someone who can't be messaged leaves no unused link behind
    const { channel } = await this.client.post<ICreateChannelResponse>("/channel/private", { userGuids: [userGuid] });
    const { link } = await this.createInviteLink(serverId, { expiresInSeconds: INVITE_LINK_SECONDS, maxUses: 1 });
    return this.client.post<ISendMessageResponse>(`/message/channel/${channel.id}`, {
      content: inviteLinkUrl(link.code, siteUrl),
    });
  }
}
