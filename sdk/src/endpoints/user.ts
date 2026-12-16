import { RESTClient } from "../client.js";
import {
  IApiResponse,
  IUpdateUserResponse,
  IUpdateUserStatusResponse,
  IUserStatus,
  IUpdateUserPreferencesResponse,
  IDeleteUserResponse,
  ISearchUsersResponse,
  IClientPreferences,
  IProfileUpdate,
  IUserProfileResponse,
  IOwnBadgesResponse,
  IOwnBadgeResponse,
} from "../types/index.js";

export class UserEndpoint {
  constructor(private client: RESTClient) {}

  /**
   * Someone's whole profile, by their GUID: bio, colours, CSS, badges, and the
   * servers and friends you have in common. Badges from a server are included
   * only when you are in that server too.
   */
  async getProfile(userGuid: string): Promise<IUserProfileResponse> {
    return this.client.get<IUserProfileResponse>(`/user/${encodeURIComponent(userGuid)}/profile`);
  }

  /**
   * Change your own profile. Fields left out are unchanged; null clears one.
   * Pictures are pending media ids from `api.media.uploadMediaFile`.
   */
  async updateUserProfile(params: IProfileUpdate): Promise<IUpdateUserResponse> {
    return this.client.patch<IUpdateUserResponse>("/user", params);
  }

  /** Unlock the Turbo Pro Max easter egg. No payment or application text is sent. */
  async unlockTurbo(): Promise<IUpdateUserResponse> {
    return this.client.post<IUpdateUserResponse>("/user/turbo", {});
  }

  /** Disable your Turbo status without changing your appearance preferences. */
  async disableTurbo(): Promise<IUpdateUserResponse> {
    return this.client.delete<IUpdateUserResponse>("/user/turbo");
  }

  /**
   * Your status as everyone else sees it, and its message. Idle, do not disturb
   * and offline (invisible) are kept for when you next connect; online clears that.
   */
  async updateStatus(params: {
    activeStatus?: IUserStatus;
    statusMessage?: string | null;
    statusEmoji?: string | null;
  }): Promise<IUpdateUserStatusResponse> {
    return this.client.put<IUpdateUserStatusResponse>("/user/status", params);
  }

  /** Bind queued saves to their original session, even if the client's token changes. */
  async updateUserPreferences(
    preferences: IClientPreferences,
    options?: { token?: string; signal?: AbortSignal },
  ): Promise<IUpdateUserPreferencesResponse> {
    return this.client.patch<IUpdateUserPreferencesResponse>(
      "/user/preferences",
      { preferences },
      {
        ...(options?.token ? { headers: { Authorization: `Bearer ${options.token}` } } : {}),
        signal: options?.signal,
      },
    );
  }

  /** every badge you hold, including ones you have hidden */
  async getOwnBadges(): Promise<IOwnBadgesResponse> {
    return this.client.get<IOwnBadgesResponse>("/user/badges");
  }

  /** show or hide a badge you were given on your profile */
  async setBadgeHidden(badgeId: number, hidden: boolean): Promise<IOwnBadgeResponse> {
    return this.client.patch<IOwnBadgeResponse>(`/user/badges/${badgeId}`, { hidden });
  }

  /** the "badge unlocked" popup has been shown for these, so no device shows it again */
  async markBadgesSeen(badgeIds: number[]): Promise<IApiResponse> {
    return this.client.post<IApiResponse>("/user/badges/seen", { badgeIds });
  }

  /** Delete the signed-in account. An account with an email sign-in must confirm it with `currentPassword`. */
  async deleteAccount(currentPassword?: string): Promise<IDeleteUserResponse> {
    return this.client.delete<IDeleteUserResponse>("/user", { data: { currentPassword } });
  }

  async searchUsers(query: string): Promise<ISearchUsersResponse> {
    return this.client.get<ISearchUsersResponse>(`/user/search?q=${encodeURIComponent(query)}`);
  }
}
