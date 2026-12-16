import { RESTClient } from "../client.js";
import {
  IListServerRolesResponse,
  IGetServerRoleResponse,
  ICreateServerRoleResponse,
  IUpdateServerRoleResponse,
  IDeleteServerRoleResponse,
  IAssignRoleResponse,
  IRemoveRoleResponse,
  IGetMemberRolesResponse,
  IUpdateRolePositionsResponse,
  IRoleMembersResponse,
  ISetRoleMembersResponse,
  ISetMemberRolesResponse,
  IApiResponse,
  IChannelRoleOverridesResponse,
} from "../types/index.js";

export class RoleEndpoint {
  constructor(private client: RESTClient) {}

  async listServerRoles(serverId: number): Promise<IListServerRolesResponse> {
    return this.client.get<IListServerRolesResponse>(`/role/${serverId}`);
  }

  async getServerRole(serverId: number, roleId: number): Promise<IGetServerRoleResponse> {
    return this.client.get<IGetServerRoleResponse>(`/role/${serverId}/${roleId}`);
  }

  async createServerRole(serverId: number, data?: Record<string, any>): Promise<ICreateServerRoleResponse> {
    return this.client.post<ICreateServerRoleResponse>(`/role/${serverId}`, data);
  }

  async updateServerRole(
    serverId: number,
    roleId: number,
    data: Record<string, any>,
  ): Promise<IUpdateServerRoleResponse> {
    return this.client.patch<IUpdateServerRoleResponse>(`/role/${serverId}/${roleId}`, data);
  }

  async deleteServerRole(serverId: number, roleId: number): Promise<IDeleteServerRoleResponse> {
    return this.client.delete<IDeleteServerRoleResponse>(`/role/${serverId}/${roleId}`);
  }

  async assignRoleToMember(serverId: number, userGuid: string, roleId: number): Promise<IAssignRoleResponse> {
    return this.client.post<IAssignRoleResponse>(`/role/${serverId}/member/${encodeURIComponent(userGuid)}`, {
      roleId,
    });
  }

  async removeRoleFromMember(serverId: number, userGuid: string, roleId: number): Promise<IRemoveRoleResponse> {
    return this.client.delete<IRemoveRoleResponse>(
      `/role/${serverId}/member/${encodeURIComponent(userGuid)}/${roleId}`,
    );
  }

  async getMemberRoles(serverId: number, userGuid: string): Promise<IGetMemberRolesResponse> {
    return this.client.get<IGetMemberRolesResponse>(`/role/${serverId}/member/${encodeURIComponent(userGuid)}`);
  }

  /**
   * replace every role a member holds with `roleIds`; roles the caller may not
   * manage are left as they are
   */
  async setMemberRoles(serverId: number, userGuid: string, roleIds: number[]): Promise<ISetMemberRolesResponse> {
    return this.client.put<ISetMemberRolesResponse>(`/role/${serverId}/member/${encodeURIComponent(userGuid)}`, {
      roleIds,
    });
  }

  async getRoleMembers(serverId: number, roleId: number): Promise<IRoleMembersResponse> {
    return this.client.get<IRoleMembersResponse>(`/role/${serverId}/${roleId}/members`);
  }

  /** replace everyone who holds a role with the people `userGuids` names */
  async setRoleMembers(serverId: number, roleId: number, userGuids: string[]): Promise<ISetRoleMembersResponse> {
    return this.client.put<ISetRoleMembersResponse>(`/role/${serverId}/${roleId}/members`, { userGuids });
  }

  async updateRolePositions(
    serverId: number,
    updates: {
      roleId: number;
      position: number;
    }[],
  ): Promise<IUpdateRolePositionsResponse> {
    return this.client.post<IUpdateRolePositionsResponse>(`/role/${serverId}/positions`, updates);
  }

  /** every role's allow and deny for a category, which its synced channels follow */
  async getCategoryRoleOverrides(serverId: number, categoryId: number): Promise<IChannelRoleOverridesResponse> {
    return this.client.get<IChannelRoleOverridesResponse>(`/role/${serverId}/category/${categoryId}/overrides`);
  }

  /** set or clear a category override for a role; its synced channels take the change too */
  async setCategoryRoleOverride(
    serverId: number,
    categoryId: number,
    roleId: number,
    allow: Record<string, boolean> = {},
    deny: Record<string, boolean> = {},
  ): Promise<IApiResponse> {
    return this.client.patch<IApiResponse>(`/role/${serverId}/category/${categoryId}/role/${roleId}`, {
      allow,
      deny,
    });
  }

  /** every role's allow and deny for one channel */
  async getChannelRoleOverrides(serverId: number, channelId: number): Promise<IChannelRoleOverridesResponse> {
    return this.client.get<IChannelRoleOverridesResponse>(`/role/${serverId}/channel/${channelId}/overrides`);
  }

  /**
   * set or clear a channel override for a role. Clearing both on a channel that
   * is not private removes the override; on a private channel the role keeps
   * its place on the access list.
   */
  async setChannelRoleOverride(
    serverId: number,
    channelId: number,
    roleId: number,
    allow: Record<string, boolean> = {},
    deny: Record<string, boolean> = {},
  ): Promise<IApiResponse> {
    return this.client.patch<IApiResponse>(`/role/${serverId}/channel/${channelId}/role/${roleId}`, {
      allow,
      deny,
    });
  }
}
