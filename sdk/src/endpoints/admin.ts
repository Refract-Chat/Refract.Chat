import { RESTClient } from "../client.js";
import {
  IAdminUsersResponse,
  IAdminUserDetailsResponse,
  IAdminServersResponse,
  IAdminStatsResponse,
  IAdminPendingUsersResponse,
  IAdminUpdateUserRoleResponse,
  IAdminUpdateUserRolesResponse,
  IAdminDeleteUsersResponse,
  IUserInstanceRole,
  ICreateIpBansResponse,
  IIpBansResponse,
  IUserIpAddressesResponse,
  IAdminFederationResponse,
  IAdminFederationIssuesResponse,
  IAdminFederationIssuesActionResponse,
  IAdminFederatedInstanceResponse,
  IAdminFederationWipeResponse,
  IFederationHeldDecision,
  IInstanceConfigResponse,
  IUpdateInstanceConfig,
  AnalyticsRange,
  AnalyticsWindow,
  IAnalyticsDashboardResponse,
  IAnalyticsSettings,
  IAnalyticsSettingsResponse,
  IAnalyticsPreferences,
  IAnalyticsPreferencesResponse,
  IInstancePushRelayResponse,
} from "../types/index.js";

export class AdminEndpoint {
  constructor(private client: RESTClient) {}

  /** The other instances this one knows, and any waiting for a decision. Instance admins only. */
  async getFederation(): Promise<IAdminFederationResponse> {
    return this.client.get<IAdminFederationResponse>("/admin/federation");
  }

  /** Let in an instance waiting for approval, applying or throwing away what it sent meanwhile. */
  async approveInstance(
    instanceId: number,
    heldMessages: IFederationHeldDecision,
  ): Promise<IAdminFederatedInstanceResponse> {
    return this.client.post(`/admin/federation/instances/${instanceId}/approve`, { heldMessages });
  }

  /** Refuse an instance: nothing more is taken from it or sent to it. */
  async rejectInstance(instanceId: number): Promise<IAdminFederatedInstanceResponse> {
    return this.client.post(`/admin/federation/instances/${instanceId}/reject`);
  }

  /** Trust the new key an instance shows, applying or throwing away what it signed with it meanwhile. */
  async acceptInstanceKey(
    instanceId: number,
    heldMessages: IFederationHeldDecision,
  ): Promise<IAdminFederatedInstanceResponse> {
    return this.client.post(`/admin/federation/instances/${instanceId}/key/accept`, { heldMessages });
  }

  /** Refuse the new key an instance shows; what was signed with it is thrown away. */
  async rejectInstanceKey(instanceId: number): Promise<IAdminFederatedInstanceResponse> {
    return this.client.post(`/admin/federation/instances/${instanceId}/key/reject`);
  }

  /** Check now whether an unavailable instance is back, sending what waits for it if it is. */
  async checkInstance(instanceId: number): Promise<IAdminFederatedInstanceResponse> {
    return this.client.post(`/admin/federation/instances/${instanceId}/check`);
  }

  /** What was sent to an instance and has a problem, newest first. */
  async getInstanceIssues(instanceId: number): Promise<IAdminFederationIssuesResponse> {
    return this.client.get(`/admin/federation/instances/${instanceId}/issues`);
  }

  /** Send again what has a problem at an instance: these issues (by key), or every one there. */
  async retryInstanceIssues(instanceId: number, keys?: string[]): Promise<IAdminFederationIssuesActionResponse> {
    return this.client.post(`/admin/federation/instances/${instanceId}/issues/retry`, keys ? { keys } : {});
  }

  /** Forget problems at an instance without sending again: these issues (by key), or every one there. */
  async dismissInstanceIssues(instanceId: number, keys?: string[]): Promise<IAdminFederationIssuesActionResponse> {
    return this.client.post(`/admin/federation/instances/${instanceId}/issues/dismiss`, keys ? { keys } : {});
  }

  /**
   * Remove everything held about an instance: copies of its people, servers and
   * conversations, what its people did here, and its pinned key. It can then
   * federate again from scratch, as if it had never been in touch.
   */
  async wipeInstance(instanceId: number): Promise<IAdminFederationWipeResponse> {
    return this.client.post(`/admin/federation/instances/${instanceId}/wipe`);
  }

  /** Historical telemetry and current inventory. Instance admins only. */
  async getAnalytics(window?: AnalyticsRange | AnalyticsWindow): Promise<IAnalyticsDashboardResponse> {
    const query =
      typeof window === "object"
        ? `?start=${Math.round(window.start)}&end=${Math.round(window.end)}`
        : window
          ? "?range=" + encodeURIComponent(window)
          : "";
    return this.client.get("/admin/analytics" + query);
  }

  async updateAnalyticsSettings(settings: Partial<IAnalyticsSettings>): Promise<IAnalyticsSettingsResponse> {
    return this.client.patch("/admin/analytics/settings", settings);
  }

  /** Saves only the signed-in administrator's dashboard layout. */
  async updateAnalyticsPreferences(
    preferences: Partial<IAnalyticsPreferences>,
  ): Promise<IAnalyticsPreferencesResponse> {
    return this.client.patch("/admin/analytics/preferences", preferences);
  }

  async getPushRelay(): Promise<IInstancePushRelayResponse> {
    return this.client.get("/admin/push-relay");
  }

  async registerPushRelay(): Promise<IInstancePushRelayResponse> {
    return this.client.post("/admin/push-relay/register");
  }

  /** Checks approval and securely stores credentials on the instance when approved. */
  async checkPushRelay(): Promise<IInstancePushRelayResponse> {
    return this.client.post("/admin/push-relay/check");
  }

  /** The instance's configuration (see CONFIG_KEYS), without secrets. */
  async getConfig(): Promise<IInstanceConfigResponse> {
    return this.client.get("/admin/config");
  }

  /** Validated against CONFIG_KEYS and saved together; applies everywhere at once. */
  async updateConfig(changes: IUpdateInstanceConfig): Promise<IInstanceConfigResponse> {
    return this.client.patch("/admin/config", changes);
  }

  async getAdminUsers(): Promise<IAdminUsersResponse> {
    return this.client.get<IAdminUsersResponse>("/admin/users");
  }

  /** The servers an account belongs to and the bans on it. Instance admins only. */
  async getAdminUserDetails(userGuid: string): Promise<IAdminUserDetailsResponse> {
    return this.client.get<IAdminUserDetailsResponse>("/admin/users/" + encodeURIComponent(userGuid));
  }

  async getAdminServers(): Promise<IAdminServersResponse> {
    return this.client.get<IAdminServersResponse>("/admin/servers");
  }

  async getAdminStats(): Promise<IAdminStatsResponse> {
    return this.client.get<IAdminStatsResponse>("/admin/stats");
  }

  async getPendingUsers(): Promise<IAdminPendingUsersResponse> {
    return this.client.get<IAdminPendingUsersResponse>("/admin/approvals/pending");
  }

  /** Instance admins only. */
  async listIpBans(): Promise<IIpBansResponse> {
    return this.client.get<IIpBansResponse>("/admin/ip-bans");
  }

  /**
   * Ban one address or CIDR range, or every address a user has connected from.
   * Instance admins only; the address you are connected from is refused.
   */
  async createIpBan(
    payload: { address: string; reason?: string } | { userGuid: string; reason?: string },
  ): Promise<ICreateIpBansResponse> {
    return this.client.post<ICreateIpBansResponse>("/admin/ip-bans", payload);
  }

  async deleteIpBan(banId: number): Promise<{ success: boolean }> {
    return this.client.delete("/admin/ip-bans/" + banId);
  }

  /** Addresses a user has connected from, most recent first. Instance admins only. */
  async getUserIpAddresses(userGuid: string): Promise<IUserIpAddressesResponse> {
    return this.client.get<IUserIpAddressesResponse>("/admin/users/" + encodeURIComponent(userGuid) + "/ips");
  }

  /**
   * Clear someone's profile customisation: display name, pronouns, bio,
   * colours, shape, custom CSS and pictures. Their username and badges stay.
   */
  async resetUserProfile(userGuid: string): Promise<{ success: boolean }> {
    return this.client.post("/admin/users/" + encodeURIComponent(userGuid) + "/profile/reset");
  }

  async updateUserRole(userGuid: string, newRole: string): Promise<IAdminUpdateUserRoleResponse> {
    return this.client.post<IAdminUpdateUserRoleResponse>("/admin/users/" + encodeURIComponent(userGuid) + "/role", {
      newRole,
    });
  }

  /** Apply one role atomically to 1–100 users. */
  async updateUserRoles(userGuids: string[], newRole: IUserInstanceRole): Promise<IAdminUpdateUserRolesResponse> {
    return this.client.post("/admin/users/bulk/role", { userGuids, newRole });
  }

  /** Delete an account after transferring any servers it owns. Instance admins only. */
  async deleteUser(userGuid: string): Promise<IAdminDeleteUsersResponse> {
    return this.client.delete("/admin/users/" + encodeURIComponent(userGuid));
  }

  /** Delete 1–100 accounts atomically. The signed-in administrator cannot be included. */
  async deleteUsers(userGuids: string[]): Promise<IAdminDeleteUsersResponse> {
    return this.client.post("/admin/users/bulk/delete", { userGuids });
  }
}
