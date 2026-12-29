import React, { useState } from "react";
import {
  api,
  channelPermissions,
  DEFAULT_INSTANCE_RATE_LIMITS,
  serializePermissions,
  serverPermissions,
} from "@refract-chat/sdk";
import type { IServerRole } from "@refract-chat/sdk";
import { ShellNavigation } from "../../src/components/shell/ShellNavigation";
import { FriendsHome } from "../../src/components/shell/FriendsHome";
import { UserMenu } from "../../src/components/UserMenu";
import { MessageMenu } from "../../src/components/MessageMenu";
import { InvitePeopleDialog } from "../../src/components/InvitePeopleDialog";
import { JoinServerDialog } from "../../src/components/invites/JoinServerDialog";
import { InstanceConfigSettings } from "../../src/components/InstanceConfigSettings";
import { DevAudioPanel } from "../../src/components/DevAudioPanel";
import { SearchSidebar } from "../../src/components/SearchSidebar";
import { Input } from "../../src/components/ui/input";
import { Textarea } from "../../src/components/ui/textarea";
import { authActions, setAuthInstanceRole } from "./contexts";
import { FALLBACK_UPLOAD_LIMITS, describeAttachmentRejection, selectAttachableFiles } from "../../src/lib/attachments";
import { friendStore } from "../../src/lib/stores/friendStore";
import { useMovedData } from "./movedData";
import { ServerMembersTab } from "../../src/components/roles/ServerMembersTab";
import { RoleEditor } from "../../src/components/roles/RoleEditor";

const roleAssignmentScenario = new URLSearchParams(location.search).has("roleAssignment");
const roleRows = [
  { id: 4, name: "Owner", position: 0, systemKey: "owner" },
  {
    id: 5,
    name: "Moderator",
    position: 2,
    serverPermissionMask: serializePermissions(serverPermissions.assign_roles),
  },
  { id: 6, name: "Member", position: 3 },
  ...(roleAssignmentScenario
    ? [
        { id: 7, name: "Administrator", position: 4, serverPermissionMask: "1" },
        {
          id: 8,
          name: "Channel manager",
          position: 5,
          defaultChannelPermissionMask: serializePermissions(channelPermissions.manage_messages),
        },
      ]
    : []),
];

export function configureReview(control: any) {
  control.authActions = authActions;
  control.setInstanceRole = setAuthInstanceRole;
  control.passwordChangeResponse = { success: true };
  control.passwordChangeError = null;
  api.auth.changePassword = async () => {
    if (control.passwordChangeError) throw control.passwordChangeError;
    return control.passwordChangeResponse;
  };
  if (roleAssignmentScenario) setAuthInstanceRole("USER");
  const assignments = new Map<number, Set<number>>([
    [1, new Set(roleAssignmentScenario ? [5] : [])],
    [2, new Set(roleAssignmentScenario ? [7] : [])],
  ]);
  const serverList = api.server.getUserServers.bind(api.server);
  api.server.getUserServers = async () => {
    const result = await serverList();
    for (const server of result.servers) {
      if (roleAssignmentScenario) server.createdBy = 3;
      for (const member of server.members ?? []) {
        if (member.userId === 2 || (roleAssignmentScenario && member.userId === 1))
          member.roles = roleRows.filter((role) => assignments.get(member.userId)?.has(role.id)) as any;
      }
    }
    return result;
  };
  // the API names people by GUID; changes are recorded by id, as the specs read them
  const idOf = (guid: string) => ({ "self-guid": 1, peer: 2, other: 3 })[guid] ?? Number.NaN;
  Object.assign(api.role, {
    listServerRoles: async () => ({ roles: roleRows }),
    assignRoleToMember: async (serverId: number, userGuid: string, roleId: number) => {
      const userId = idOf(userGuid);
      control.roleChanges.push([serverId, userId, roleId, true]);
      assignments.get(userId)?.add(roleId);
      return { success: true };
    },
    removeRoleFromMember: async (serverId: number, userGuid: string, roleId: number) => {
      const userId = idOf(userGuid);
      control.roleChanges.push([serverId, userId, roleId, false]);
      assignments.get(userId)?.delete(roleId);
      return { success: true };
    },
    setMemberRoles: async (serverId: number, userGuid: string, roleIds: number[]) => {
      const userId = idOf(userGuid);
      control.roleChanges.push([serverId, userId, roleIds]);
      assignments.set(userId, new Set(roleIds));
      return { roles: roleRows.filter((role) => roleIds.includes(role.id)) };
    },
    setRoleMembers: async (serverId: number, roleId: number, userGuids: string[]) => {
      const userIds = userGuids.map(idOf);
      control.roleChanges.push([serverId, roleId, userIds]);
      for (const [userId, roles] of assignments) {
        if (userIds.includes(userId)) roles.add(roleId);
        else roles.delete(roleId);
      }
      return { added: [], removed: [] };
    },
  });
  control.roleChanges = [];
  control.incomingRequests = [
    { id: 11, initiatorId: 2, recipientId: 1, status: "PENDING", user: { id: 2, guid: "peer", username: "peer" } },
  ];
  Object.assign(api.friends, { getIncomingFriendRequests: async () => ({ requests: control.incomingRequests }) });
  // friends for the invite dialog to list; the first invite to each is refused, and the next is sent
  control.befriendInvited = async (users: { id: number; username: string }[]) => {
    const friendships = users.map((user) => ({
      id: user.id,
      initiatorId: 1,
      recipientId: user.id,
      status: "ACCEPTED",
      user,
    }));
    Object.assign(api.friends, { getFriends: async () => ({ friendships }) });
    control.invites = [];
    Object.assign(api.server, {
      sendInvite: async (...invite: unknown[]) => {
        control.invites.push(invite);
        if (control.invites.length > 1) return {};
        const error = { code: "messaging_not_allowed", message: `${users[0].username} takes no messages from you.` };
        throw { response: { status: 403, data: { success: false, error } } };
      },
    });
    await friendStore.refreshFriends();
  };
  const directory = [
    { id: 42, guid: "alice", username: "alice" },
    { id: 43, guid: "1234", username: "1234" },
  ];
  control.searches = [];
  control.delayedSearches = [];
  Object.assign(api.user, {
    searchUsers: async (query: string) => {
      control.searches.push(query);
      if (query === "old")
        return new Promise((resolve) =>
          control.delayedSearches.push(() => resolve({ users: [{ id: 44, username: "old-result" }] })),
        );
      return { users: directory.filter((user) => user.username.includes(query) || String(user.id) === query) };
    },
  });
  control.instanceSettings = {
    // a development instance (NODE_ENV) shows admins the audio test panel
    developerMode: false,
    rateLimits: { ...DEFAULT_INSTANCE_RATE_LIMITS },
    uploads: { maxFileSizeMb: 100, jsonBodyLimitBytes: 102400 },
    gifs: {
      enabled: false,
      contentFilter: "medium",
      apiKeyConfigured: false,
      apiKeySource: null,
      gifgooderConfigured: false,
    },
  };
  control.settingsUpdates = [];
  control.settingsUpdateError = null;
  Object.assign(api.instance, {
    getLocalDetails: async () => ({
      instanceDetails: {
        developerMode: control.instanceSettings.developerMode,
        uploads: {
          ...FALLBACK_UPLOAD_LIMITS,
          maxFileSizeBytes: control.instanceSettings.uploads.maxFileSizeMb * 1024 * 1024,
        },
        gifs: {
          enabled: control.instanceSettings.gifs.enabled && control.instanceSettings.gifs.apiKeyConfigured,
          provider: "klipy",
        },
      },
    }),
  });
  // the settings page saves config keys; the fake instance details follow the ones they report
  Object.assign(api.admin, {
    getConfig: async () => ({
      values: {
        "gifs.enabled": { value: control.instanceSettings.gifs.enabled, isSet: false },
        "gifs.klipyApiKey": { isSet: control.instanceSettings.gifs.apiKeyConfigured },
        "uploads.maxFileSizeMb": { value: control.instanceSettings.uploads.maxFileSizeMb, isSet: false },
      },
      uploadCeilingMb: 600,
      storage: {
        dataDir: "/data",
        mediaStorage: "local" as const,
        instanceKey: { path: "/data/instance-x25519.pem", publicKey: "MCowBQYDK2VuAyEA" },
        federationKeyPath: "/data/federation/instance-ed25519.pem",
      },
    }),
    updateConfig: async (update: any) => {
      if (control.settingsUpdateError) throw control.settingsUpdateError;
      control.settingsUpdates.push(update);
      const values = update.values ?? {};
      const settings = control.instanceSettings;
      if ("gifs.enabled" in values) settings.gifs.enabled = values["gifs.enabled"];
      if (values["gifs.klipyApiKey"]) settings.gifs.apiKeyConfigured = true;
      if ("uploads.maxFileSizeMb" in values) settings.uploads.maxFileSizeMb = values["uploads.maxFileSizeMb"];
      return api.admin.getConfig();
    },
  });
  control.selectFiles = (files: File[]) => {
    const selection = selectAttachableFiles(files, 0, control.data.uploadLimits);
    return { accepted: selection.accepted.map((file) => file.name), message: describeAttachmentRejection(selection) };
  };
  Object.assign(api.server, {
    joinWithInviteLink: async () => {
      throw {
        code: "ERR_BAD_REQUEST",
        response: { status: 403, data: { success: false, error: { code: "user_banned" } } },
      };
    },
  });
}

function Controls() {
  const data = useMovedData();
  const [inviting, setInviting] = useState(false);
  const [joining, setJoining] = useState(false);
  const [searching, setSearching] = useState(true);
  const [query, setQuery] = useState("");
  return (
    <div
      className="modern-shell"
      data-layout="fusion"
      style={{ display: "flex", flexDirection: "row", minHeight: "100vh", overflow: "auto" }}>
      <ShellNavigation />
      <aside style={{ width: 360, flexShrink: 0 }}>
        <FriendsHome />
      </aside>
      <main className="flex-1 p-4 space-y-3">
        <Input aria-label="Review input" defaultValue="Readable text" />
        <Textarea aria-label="Review textarea" defaultValue="Readable text" />
        <UserMenu userId={2} username="peer" serverId={1} card={false}>
          <button>Review member</button>
        </UserMenu>
        <MessageMenu
          message={{ id: 101, channelId: 10, createdBy: 2, author: { id: 2, guid: "peer", username: "peer" } } as any}
          handlers={{
            onReply: () => {},
            onForward: () => {},
            onEdit: () => {},
            onDelete: () => {},
            onOpenProfile: () => {},
          }}>
          {() => <button>Review message</button>}
        </MessageMenu>
        <button onClick={() => setInviting(true)}>Review invite</button>
        <button onClick={() => setJoining(true)}>Review join</button>
        <button onClick={() => setSearching(true)}>Open message search</button>
        <InvitePeopleDialog
          server={inviting ? (data.currentServer ?? undefined) : undefined}
          onOpenChange={setInviting}
        />
        <JoinServerDialog open={joining} onOpenChange={setJoining} />
        <InstanceConfigSettings />
        <DevAudioPanel />
      </main>
      <SearchSidebar
        open={searching}
        onClose={() => setSearching(false)}
        query={query}
        onQueryChange={setQuery}
        // server 1's text channel; a picked result is recorded rather than jumped to
        channelId={10}
        onJumpToMessage={(messageId) => ((window as any).regression.searchJumps ??= []).push(messageId)}
      />
    </div>
  );
}

export function ReviewProbe() {
  if (roleAssignmentScenario) return <RoleAssignmentProbe />;
  return <Controls />;
}

function RoleAssignmentProbe() {
  const [panel, setPanel] = useState("members");
  return (
    <main className="p-6 space-y-4">
      <UserMenu userId={2} username="peer" serverId={1} card={false}>
        <button>Peer roles</button>
      </UserMenu>
      <button onClick={() => setPanel("members")}>Edit member roles</button>
      <button onClick={() => setPanel("role")}>Edit administrator members</button>
      {panel === "members" ? (
        <ServerMembersTab />
      ) : (
        <RoleEditor
          role={roleRows.find((role) => role.id === 7) as IServerRole}
          onClose={() => {}}
          onCreated={() => {}}
        />
      )}
    </main>
  );
}
