import { RESTClient } from "../client.js";
import {
  IApiResponse,
  IBadgeInput,
  IBadgeResponse,
  IBadgesResponse,
  IBadgeHolderResponse,
  IBadgeHoldersResponse,
} from "../types/index.js";

/**
 * Badges: pictures shown on people's profiles.
 *
 * A server's badges are made and given out by members with `manage_badges`,
 * and only show to people who share that server. Instance badges are made by
 * instance admins, for things like events and easter eggs, and show
 * everywhere. Both kinds share the badge id routes; which permission a change
 * needs follows from the badge.
 */
export class BadgeEndpoint {
  constructor(private client: RESTClient) {}

  async listServerBadges(serverId: number): Promise<IBadgesResponse> {
    return this.client.get<IBadgesResponse>(`/badges/server/${serverId}`);
  }

  async createServerBadge(serverId: number, badge: IBadgeInput & { name: string }): Promise<IBadgeResponse> {
    return this.client.post<IBadgeResponse>(`/badges/server/${serverId}`, badge);
  }

  /** Instance admins only. */
  async listInstanceBadges(): Promise<IBadgesResponse> {
    return this.client.get<IBadgesResponse>("/badges/instance");
  }

  /** Instance admins only. */
  async createInstanceBadge(badge: IBadgeInput & { name: string }): Promise<IBadgeResponse> {
    return this.client.post<IBadgeResponse>("/badges/instance", badge);
  }

  async updateBadge(badgeId: number, changes: IBadgeInput): Promise<IBadgeResponse> {
    return this.client.patch<IBadgeResponse>(`/badges/${badgeId}`, changes);
  }

  /** Deleting a badge takes it off everyone who had it. */
  async deleteBadge(badgeId: number): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/badges/${badgeId}`);
  }

  async listHolders(badgeId: number): Promise<IBadgeHoldersResponse> {
    return this.client.get<IBadgeHoldersResponse>(`/badges/${badgeId}/holders`);
  }

  /** Give someone a badge, or change the reason on one they have. A server badge needs them to be a member. */
  async assign(badgeId: number, userGuid: string, reason?: string | null): Promise<IBadgeHolderResponse> {
    return this.client.put<IBadgeHolderResponse>(`/badges/${badgeId}/holders/${encodeURIComponent(userGuid)}`, {
      reason: reason ?? null,
    });
  }

  async unassign(badgeId: number, userGuid: string): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/badges/${badgeId}/holders/${encodeURIComponent(userGuid)}`);
  }
}
