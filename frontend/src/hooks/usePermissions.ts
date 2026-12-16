import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  ChannelType,
  channelPermissions,
  privateChannelPermissions,
  hasServerPermission as maskHasServerPermission,
  parsePermissionMask,
  TIMEOUT_DENIED_CHANNEL_PERMISSIONS,
  type ChannelPermission,
  type IChannel,
  type IServerRole,
  type IUserInstanceRole,
  type IUserOwn,
  type ServerPermission,
} from "@refract-chat/sdk";
import { useAuth } from "../contexts/AuthContext";
import { expiryTimerDelay } from "../lib/expiryTimer";
import { conversationStore, NO_CONVERSATIONS } from "../lib/stores/conversationStore";
import { serverMemberStore, type ServerMember } from "../lib/stores/serverMemberStore";
import { NO_SERVERS, serverStore, type ServerRecord } from "../lib/stores/serverStore";
import { voiceAccessStore, type VoiceAccess } from "../lib/stores/voiceAccessStore";
import { useChannelLookup } from "./useChannels";
import { useCurrentUser } from "./useCurrentUser";
import { useSelectedChannelId, useSelectedServerId } from "./useSelection";

/** What a block takes away in a one-to-one conversation; reading is untouched. */
const BLOCKED_CONVERSATION_PERMISSIONS = new Set<ChannelPermission>([
  "send_messages",
  "add_reactions",
  "upload_files",
  "create_polls",
]);

// Mirror the server so controls become unavailable for the duration of a timeout.
const TIMEOUT_DENIED_PERMISSIONS = new Set<ChannelPermission>(TIMEOUT_DENIED_CHANNEL_PERMISSIONS);

/** what permissions read of a server: who owns it, and whether it is another instance's */
type ServerAuthority = Pick<ServerRecord, "id" | "createdBy" | "instance">;

/**
 * Snapshots of only what the checks read, so a change to anything else -
 * a server renamed, a new message moving a conversation's activity on -
 * renders none of the many components asking. Each is the same array until
 * something it holds changes.
 */
let serverAuthority: { servers: readonly ServerRecord[]; list: readonly ServerAuthority[] } = {
  servers: NO_SERVERS,
  list: NO_SERVERS,
};
const sameAuthority = (a: ServerAuthority, b: ServerAuthority) =>
  a.id === b.id && a.createdBy === b.createdBy && a.instance === b.instance;
function serverAuthorities(): readonly ServerAuthority[] {
  const servers = serverStore.all();
  if (serverAuthority.servers === servers) return serverAuthority.list;
  const held = serverAuthority.list;
  const same = servers.length === held.length && servers.every((server, index) => sameAuthority(server, held[index]));
  serverAuthority = { servers, list: same ? held : servers };
  return serverAuthority.list;
}

/** what permissions read of a conversation: its type, whether it is closed, and who is in it with what role */
const accessKey = (channel: IChannel) =>
  JSON.stringify([
    channel.type,
    !!channel.messagingRefusal,
    (channel.members ?? []).map((member) => [member.userId, member.role]),
  ]);
let conversationAccess: {
  channels: readonly IChannel[];
  keys: ReadonlyMap<number, string>;
  list: readonly IChannel[];
} = { channels: NO_CONVERSATIONS, keys: new Map(), list: NO_CONVERSATIONS };
function conversationsForAccess(): readonly IChannel[] {
  const channels = conversationStore.all();
  if (conversationAccess.channels === channels) return conversationAccess.list;
  const keys = new Map(channels.map((channel) => [channel.id, accessKey(channel)]));
  const held = conversationAccess.keys;
  const same = keys.size === held.size && [...keys].every(([id, key]) => held.get(id) === key);
  // the conversations kept may be older copies, but the same in everything checked
  conversationAccess = { channels, keys, list: same ? conversationAccess.list : channels };
  return conversationAccess.list;
}

interface PermissionInputs {
  servers: readonly ServerAuthority[];
  /** the user's own membership of each server, by server id: their roles and any timeout */
  ownMemberships: Readonly<Record<number, ServerMember>>;
  /** a channel of any server held (lib/stores/channelStore) */
  findChannel: (channelId: number) => IChannel | undefined;
  privateChannels: readonly IChannel[];
  currentUser: IUserOwn | null;
  instanceRole: IUserInstanceRole | null;
  selectedServerId: number | null;
  selectedChannelId: number | null;
  temporaryVoiceAccess: VoiceAccess;
}

/**
 * What the signed-in user may do: in a server, in its open channel, or in any
 * channel or server they are in. "Open" is hooks/useSelection's, so inside a
 * split pane these answer for the pane's server and channel. Every query
 * shares the same server, channel, block and timeout rules, which mirror the
 * server's.
 */
export function usePermissions() {
  const servers = useSyncExternalStore(serverStore.subscribe, serverAuthorities);
  const ownMemberships = useSyncExternalStore(serverMemberStore.subscribe, serverMemberStore.own);
  const findChannel = useChannelLookup();
  const privateChannels = useSyncExternalStore(conversationStore.subscribe, conversationsForAccess);
  const currentUser = useCurrentUser();
  const { instanceRole } = useAuth();
  const selectedServerId = useSelectedServerId();
  const selectedChannelId = useSelectedChannelId();
  const temporaryVoiceAccess = useSyncExternalStore(voiceAccessStore.subscribe, voiceAccessStore.all);
  return usePermissionChecks({
    servers,
    ownMemberships,
    findChannel,
    privateChannels,
    currentUser,
    instanceRole,
    selectedServerId,
    selectedChannelId,
    temporaryVoiceAccess,
  });
}

/** the queries themselves, over whatever inputs they are given */
function usePermissionChecks({
  servers,
  ownMemberships,
  findChannel,
  privateChannels,
  currentUser,
  instanceRole,
  selectedServerId,
  selectedChannelId,
  temporaryVoiceAccess,
}: PermissionInputs) {
  const getServerForChannel = useCallback(
    (channel: IChannel | undefined) => {
      if (!channel?.serverId) return undefined;
      return servers.find((server) => server.id === channel.serverId);
    },
    [servers],
  );

  const getMemberRolesForServer = useCallback(
    (server: ServerAuthority | undefined) => {
      if (!server || !currentUser) return [] as IServerRole[];
      return ownMemberships[server.id]?.roles ?? [];
    },
    [currentUser, ownMemberships],
  );

  const getServerPermissionMask = useCallback(
    (server: ServerAuthority | undefined) => {
      const roles = getMemberRolesForServer(server);

      return roles.reduce((mask, role) => {
        const roleWithMasks = role as IServerRole & {
          serverPermissionMask?: unknown;
          permissions?: unknown;
        };

        const explicitMask = parsePermissionMask(roleWithMasks.serverPermissionMask);
        if (explicitMask !== 0n) {
          return mask | explicitMask;
        }

        return mask | parsePermissionMask(roleWithMasks.permissions);
      }, 0n);
    },
    [getMemberRolesForServer, parsePermissionMask],
  );

  const getDefaultChannelPermissionMask = useCallback(
    (server: ServerAuthority | undefined) => {
      const roles = getMemberRolesForServer(server);

      return roles.reduce((mask, role) => {
        const roleWithMasks = role as IServerRole & {
          defaultChannelPermissionMask?: unknown;
        };

        return mask | parsePermissionMask(roleWithMasks.defaultChannelPermissionMask);
      }, 0n);
    },
    [getMemberRolesForServer, parsePermissionMask],
  );

  // a timeout ends on its own with no event to say so, so re-render when the
  // soonest of the user's own runs out
  const [timeoutClock, setTimeoutClock] = useState(0);
  useEffect(() => {
    const now = Date.now();
    let soonest = Infinity;
    Object.values(ownMemberships).forEach((member) => {
      const until = member.timeoutUntil ? Date.parse(member.timeoutUntil) : NaN;
      if (until > now && until < soonest) soonest = until;
    });
    const delay = expiryTimerDelay(soonest, now);
    if (delay === null) return;
    const timer = setTimeout(() => setTimeoutClock((tick) => tick + 1), delay);
    return () => clearTimeout(timer);
  }, [ownMemberships, timeoutClock]);

  /** whether the user is timed out in a server; other members' timeouts are hooks/useServers useMemberTimeout */
  const isTimedOut = useCallback(
    (serverId: number) => {
      const timeoutUntil = ownMemberships[serverId]?.timeoutUntil;
      const until = timeoutUntil ? Date.parse(timeoutUntil) : NaN;
      return Number.isFinite(until) && until > Date.now();
    },
    // timeoutClock is what makes an expired timeout read as over
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ownMemberships, timeoutClock],
  );

  /**
   * Whether the user holds a server permission in any server they are in, not
   * only the open one - its member list carries their roles. Channel
   * permissions are only known for the open server.
   */
  const hasServerPermissionIn = useCallback(
    (serverId: number, permission: ServerPermission) => {
      if (!currentUser) return false;

      const server = servers.find((s) => s.id === serverId);
      if (!server) return false;

      if (server.createdBy === currentUser.id || (instanceRole === "ADMIN" && !server.instance)) return true;

      // counts what server_admin and the older coarse permissions imply
      return maskHasServerPermission(getServerPermissionMask(server), permission);
    },
    [currentUser, servers, getServerPermissionMask, instanceRole],
  );

  const hasServerPermission = useCallback(
    (permission: ServerPermission) => (selectedServerId ? hasServerPermissionIn(selectedServerId, permission) : false),
    [selectedServerId, hasServerPermissionIn],
  );

  /**
   * Whether the user holds a channel permission in this channel, as it was
   * loaded with its permission mask: a channel of any server they are in, not
   * only the open one. A split view uses it for another server's channel.
   */
  const hasChannelPermissionIn = useCallback(
    (channel: IChannel, permission: ChannelPermission) => {
      if (!currentUser) return false;

      // A block, or the other person's "Who can message me", closes a one-to-one
      // conversation for writing. Folded in here rather than checked at each
      // call site, so everything that asks "can I send here" - the composer,
      // reply, reactions, uploads, the list of places to forward to - agrees.
      if (channel.messagingRefusal && BLOCKED_CONVERSATION_PERMISSIONS.has(permission)) {
        return false;
      }

      const requiredMask = channelPermissions[permission];

      if (channel.type === ChannelType.PRIVATE) {
        const membership = channel.members?.find((member) => member.userId === currentUser.id);
        if (!membership) return false;

        // the same fixed table PermissionService.getUserPrivateChannelPermissions enforces
        const privateMask = privateChannelPermissions(membership.role);
        return (privateMask & requiredMask) === requiredMask;
      }

      const channelServer = getServerForChannel(channel);
      if (!channelServer) return false;

      if (channelServer.createdBy === currentUser.id) return true;

      if (TIMEOUT_DENIED_PERMISSIONS.has(permission) && isTimedOut(channelServer.id)) {
        return false;
      }

      // the server works out each channel's mask - private channels, access
      // lists and overrides included - and sends it with the channel. Role
      // defaults are only a fallback for a channel that arrived without one.
      const mergedChannelMask =
        channel.permissions !== undefined
          ? parsePermissionMask(channel.permissions)
          : getDefaultChannelPermissionMask(channelServer);
      return (mergedChannelMask & requiredMask) === requiredMask;
    },
    [currentUser, getServerForChannel, getDefaultChannelPermissionMask, isTimedOut],
  );

  const hasChannelPermission = useCallback(
    (permission: ChannelPermission, channelId?: number) => {
      if (!currentUser) return false;

      const resolvedChannelId = channelId ?? selectedChannelId ?? undefined;
      if (!resolvedChannelId) return false;
      if (
        temporaryVoiceAccess[resolvedChannelId] !== undefined &&
        (permission === "view_channel" || permission === "connect")
      )
        return true;

      const channel = findChannel(resolvedChannelId) ?? privateChannels.find((c) => c.id === resolvedChannelId);

      return !!channel && hasChannelPermissionIn(channel, permission);
    },
    [currentUser, selectedChannelId, findChannel, privateChannels, temporaryVoiceAccess, hasChannelPermissionIn],
  );

  return {
    hasServerPermissionIn,
    hasServerPermission,
    hasChannelPermissionIn,
    hasChannelPermission,
  };
}
