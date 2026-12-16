import { api, MediaType, type ChannelPermission, type IServerRole, type ServerPermission } from "@refract-chat/sdk";

import type { Person } from "./conversationActions";
import { uploadMediaFile } from "./media";
import { instanceStore } from "./stores/instanceStore";
import { roleStore } from "./stores/roleStore";
import { serverMemberStore } from "./stores/serverMemberStore";
import { selectionStore } from "./stores/selectionStore";
import { serverStore, type ServerRecord } from "./stores/serverStore";
import { unreadStore } from "./stores/unreadStore";

/** what the role editor sends: permission names mapped to whether they are granted */
export interface IRoleInput {
  name: string;
  color: string | null;
  permissions: Partial<Record<ServerPermission, boolean>>;
  defaultChannelPermissions: Partial<Record<ChannelPermission, boolean>>;
}

/**
 * What a member can change about a server, its roles and its members. Each
 * writes through the API, then puts the answer in the server stores
 * (lib/stores/serverStore, serverMemberStore, roleStore), so the change shows
 * here without waiting for the socket event that tells everyone else.
 *
 */
export const serverActions = {
  /** join with an invite link's code, then open the server; someone already in just opens it. `instance`: another instance whose server the invite is to */
  async joinWithInviteLink(
    code: string,
    instance?: string | null,
  ): Promise<{ serverId: number; alreadyMember: boolean }> {
    const res = await api.server.joinWithInviteLink(code, instance);
    // SERVER_JOINED refreshes too, but the server has to be in the list before it is opened
    await serverStore.refresh();
    void unreadStore.refresh();
    selectionStore.selectServer(res.serverId);
    return { serverId: res.serverId, alreadyMember: res.alreadyMember };
  },

  /** resolves to the new server, as the list now has it, or as created when a newer read of the list is still out */
  async createServer(name: string): Promise<ServerRecord> {
    const res = await api.server.createServer({ name });
    const { members: _members, ...created } = res.server as unknown as ServerRecord & { members?: unknown };
    await serverStore.refresh();
    return serverStore.get(created.id) ?? created;
  },

  /** change server details and settings; icon and banner have their own uploads */
  async updateServer(
    serverId: number,
    updates: Partial<Pick<ServerRecord, "name" | "description" | "color">> & {
      afkTimeoutSeconds?: number;
      welcomeChannelId?: number | null;
      calendarsEnabled?: boolean;
    },
  ): Promise<void> {
    const res = await api.server.updateServer(serverId, updates);
    const saved = res.server as unknown as ServerRecord;
    serverStore.update(serverId, {
      name: saved.name,
      description: saved.description,
      color: saved.color,
      config: saved.config,
    });
  },

  async uploadServerIcon(serverId: number, file: File): Promise<void> {
    try {
      const res = await uploadMediaFile(MediaType.SERVER_ICON, file, instanceStore.get().uploadLimits);
      await api.server.updateServer(serverId, { icon: res.media.id });
      // the list carries the new picture's URLs
      await serverStore.load();
    } catch (error) {
      console.error("Failed to upload server icon:", error);
      throw error;
    }
  },

  async uploadServerBanner(serverId: number, file: File): Promise<void> {
    try {
      const res = await uploadMediaFile(MediaType.SERVER_BANNER, file, instanceStore.get().uploadLimits);
      await api.server.updateServer(serverId, { banner: res.media.id });
      await serverStore.load();
    } catch (error) {
      console.error("Failed to upload server banner:", error);
      throw error;
    }
  },

  /** leave a server; its owner cannot, and deletes it instead */
  async leaveServer(serverId: number): Promise<void> {
    await api.server.leaveServer(serverId);
    serverStore.forget(serverId);
  },

  /** the owner's way out: the server and everything in it goes */
  async deleteServer(serverId: number): Promise<void> {
    await api.server.deleteServer(serverId);
    serverStore.forget(serverId);
  },

  /** hand the server to another member; the previous owner keeps the Admin role */
  async transferOwnership(serverId: number, member: Person): Promise<void> {
    await api.server.transferOwnership(serverId, member.guid);
    await serverStore.refresh();
  },

  /** set a nickname here, or null to go back to the username; SERVER_MEMBER_UPDATED tells everyone else */
  async setNickname(serverId: number, member: Person, nickname: string | null): Promise<void> {
    const res = await api.server.setNickname(serverId, member.guid, nickname);
    serverMemberStore.setNickname(serverId, member.id, res.member.nickname);
  },

  /** resolves to the created role */
  async createRole(serverId: number, role: IRoleInput): Promise<IServerRole> {
    const res = await api.role.createServerRole(serverId, {
      name: role.name,
      color: role.color ?? null,
      permissions: role.permissions ?? {},
      defaultChannelPermissions: role.defaultChannelPermissions ?? {},
    });
    await roleStore.load(serverId);
    return res.role as unknown as IServerRole;
  },

  async updateRole(serverId: number, roleId: number, updates: Partial<IRoleInput>): Promise<void> {
    await api.role.updateServerRole(serverId, roleId, {
      name: updates.name,
      color: updates.color,
      permissions: updates.permissions,
      defaultChannelPermissions: updates.defaultChannelPermissions,
    });
    await roleStore.load(serverId);
  },

  async updateRolePositions(serverId: number, updates: Array<{ roleId: number; position: number }>): Promise<void> {
    try {
      const response = await api.role.updateRolePositions(serverId, updates);
      if (response.roles) roleStore.replace(serverId, response.roles as unknown as IServerRole[]);
    } catch (error) {
      console.error("failed to batch update role positions", error);
      throw error;
    }
  },

  async deleteRole(serverId: number, roleId: number): Promise<void> {
    try {
      await api.role.deleteServerRole(serverId, roleId);
      await roleStore.load(serverId);
    } catch (error) {
      console.error("failed to delete role", error);
      throw error;
    }
  },

  // members' roles are read with the server list

  /** make `members` exactly the members holding a role */
  async setRoleMembers(serverId: number, roleId: number, members: Person[]): Promise<void> {
    await api.role.setRoleMembers(
      serverId,
      roleId,
      members.map((member) => member.guid),
    );
    await serverStore.refresh();
  },

  /** make `roleIds` exactly the roles a member holds */
  async setMemberRoles(serverId: number, member: Person, roleIds: number[]): Promise<void> {
    await api.role.setMemberRoles(serverId, member.guid, roleIds);
    await serverStore.refresh();
  },

  async toggleMemberRole(serverId: number, member: Person, roleId: number, assigned: boolean): Promise<void> {
    if (assigned) await api.role.assignRoleToMember(serverId, member.guid, roleId);
    else await api.role.removeRoleFromMember(serverId, member.guid, roleId);
    await serverStore.refresh();
  },
};
