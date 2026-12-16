import { RESTClient } from "../client.js";
import {
  IApiResponse,
  IModerationNoticesResponse,
  IServerBanResponse,
  IServerBansResponse,
  ITimeoutMemberResponse,
} from "../types/index.js";

export interface IBanOptions {
  /** sent to a member as a notice, and kept as the reason */
  message?: string | null;
  /** for moderators only */
  note?: string | null;
  /** how long until the ban lifts itself; omitted or null is permanent */
  durationSeconds?: number | null;
  /**
   * Hide what they said in the server: over this many seconds back, or "all".
   * Hidden messages stay in the log, collapsed, and anyone can reveal one.
   */
  hideMessagesSeconds?: number | "all" | null;
}

/** the longest a temporary ban can run, and how far back hiding reaches short of "all" */
export const MAX_BAN_SECONDS = 365 * 24 * 60 * 60;
export const MAX_BAN_HIDE_MESSAGES_SECONDS = 30 * 24 * 60 * 60;

export class ModerationEndpoint {
  constructor(private client: RESTClient) {}

  /** messages from moderators this user has not acknowledged yet */
  async getNotices(): Promise<IModerationNoticesResponse> {
    return this.client.get<IModerationNoticesResponse>("/moderation/notices");
  }

  async acknowledgeNotice(noticeId: number): Promise<IApiResponse> {
    return this.client.post<IApiResponse>(`/moderation/notices/${noticeId}/acknowledge`);
  }

  /**
   * stop a member sending, reacting or joining voice for `durationSeconds`.
   * a non-empty `message` is delivered to them as a notice.
   */
  async timeoutMember(
    serverId: number,
    userGuid: string,
    durationSeconds: number,
    message?: string | null,
  ): Promise<ITimeoutMemberResponse> {
    return this.client.post<ITimeoutMemberResponse>(
      `/moderation/servers/${serverId}/members/${encodeURIComponent(userGuid)}/timeout`,
      { durationSeconds, message },
    );
  }

  async removeTimeout(serverId: number, userGuid: string): Promise<ITimeoutMemberResponse> {
    return this.client.delete<ITimeoutMemberResponse>(
      `/moderation/servers/${serverId}/members/${encodeURIComponent(userGuid)}/timeout`,
    );
  }

  /** remove a member from a voice call; they may rejoin */
  async disconnectFromVoice(channelId: number, userGuid: string, message?: string | null): Promise<IApiResponse> {
    return this.client.post<IApiResponse>(
      `/moderation/voice/${channelId}/members/${encodeURIComponent(userGuid)}/disconnect`,
      { message },
    );
  }

  /**
   * Ban someone: remove them if they are a member, and stop them joining
   * until the ban is lifted. Anyone can be banned by GUID, member or not.
   */
  async banMember(serverId: number, userGuid: string, options: IBanOptions = {}): Promise<IApiResponse> {
    return this.client.post<IApiResponse>(
      `/moderation/servers/${serverId}/bans/${encodeURIComponent(userGuid)}`,
      options,
    );
  }

  /** everyone banned from a server, most recent first */
  async listBans(serverId: number): Promise<IServerBansResponse> {
    return this.client.get<IServerBansResponse>(`/moderation/servers/${serverId}/bans`);
  }

  /**
   * lift a ban; they can be invited again, but are not added back. With
   * `unhideMessages`, what was hidden when they were banned shows again.
   */
  async unbanMember(
    serverId: number,
    userGuid: string,
    options: { unhideMessages?: boolean } = {},
  ): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/moderation/servers/${serverId}/bans/${encodeURIComponent(userGuid)}`, {
      params: options.unhideMessages ? { unhideMessages: "true" } : undefined,
    });
  }

  /** set the moderators' note on a ban; null or empty clears it */
  async updateBanNote(serverId: number, userGuid: string, note: string | null): Promise<IServerBanResponse> {
    return this.client.patch<IServerBanResponse>(
      `/moderation/servers/${serverId}/bans/${encodeURIComponent(userGuid)}`,
      { note },
    );
  }
}
