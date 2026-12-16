import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import {
  api,
  ChannelType,
  hasChannelPermission,
  isMentionFor,
  parsePermissionMask,
  privateChannelPermissions,
  SocketEventType,
  toApiErrorResponse,
  type ChannelPermission,
  type ChannelReadStateUpdatedEvent,
  type IChannel,
  type IChannelCategory,
  type IFriendship,
  type IMessage,
  type IServer,
  type IUserFull,
  type IUserOwn,
  type IUserProfileUpdatedEvent,
  type IUserSimple,
  type IUserStatusUpdate,
} from "@refract-chat/sdk";

import { userGuids, type UserGuids } from "../lib/callPeople";
import { jsonCache } from "../lib/diskCache";
import { userDisplayName } from "../lib/format";
import { isUnreadMessageFor } from "../lib/messageRows";
import { storage } from "../lib/storage";
import { useSession } from "./SessionContext";
import { useSocket } from "./SocketContext";

export interface ServerChannels {
  channels: IChannel[];
  categories: IChannelCategory[];
}

type NameSource = Pick<IUserSimple, "username" | "displayName">;

interface Counts {
  channels: Record<number, number>;
  servers: Record<number, number>;
}

export interface UnreadCounts extends Counts {
  // the same, counting only unread messages that mention you
  mentions: Counts;
}

interface DataValue {
  updateServer: (serverId: number, changes: Parameters<typeof api.server.updateServer>[1]) => Promise<IServer>;
  updateChannel: (channel: IChannel, changes: Parameters<typeof api.channel.updateChannel>[2]) => Promise<IChannel>;
  servers: IServer[];
  serversLoaded: boolean;
  privateChannels: IChannel[];
  privateLoaded: boolean;
  friends: IFriendship[];
  incomingRequests: IFriendship[];
  outgoingRequests: IFriendship[];
  friendsLoaded: boolean;
  friendsError: string | null;
  loadFriends: () => Promise<void>;
  searchUsers: (query: string) => Promise<IUserSimple[]>;
  sendFriendRequest: (userGuid: string) => Promise<void>;
  acceptFriendRequest: (friendshipId: number) => Promise<void>;
  rejectFriendRequest: (friendshipId: number) => Promise<void>;
  cancelFriendRequest: (friendshipId: number) => Promise<void>;
  createPrivateChannel: (userGuids: string[]) => Promise<number>;
  channelsByServer: Record<number, ServerChannels | undefined>;
  unread: UnreadCounts;

  selectedServerId: number | null;
  selectServer: (serverId: number) => void;

  loadServerChannels: (serverId: number) => Promise<void>;
  refresh: () => Promise<void>;
  findChannel: (channelId: number) => IChannel | undefined;
  /** whether you may do something in a channel, as the web client works it out */
  can: (permission: ChannelPermission, channel: IChannel | undefined) => boolean;
  /** a member's name as this server shows it: nickname, then display name, then username */
  displayName: (userId: number, serverId: number | null, fallback?: NameSource | null) => string;
  /** someone's profile from a server's members or a conversation's, for their picture */
  findUser: (userId: number, serverId: number | null) => IUserFull | null;
  /** the id here of whoever a GUID names, on this instance or another; calls know people only by GUID */
  userIdByGuid: (guid: string) => number | null;

  /** the conversation on screen, which new messages don't count as unread in */
  setActiveChannel: (channelId: number | null) => void;
  isActiveChannel: (channelId: number) => boolean;
  markRead: (channelId: number, messageId: number) => void;
  markChannelRead: (channelId: number) => Promise<void>;
  markServerRead: (serverId: number) => Promise<void>;
}

const DataContext = createContext<DataValue | null>(null);

const byRecentActivity = (a: IChannel, b: IChannel) =>
  new Date(b.lastMessageAt ?? b.createdAt).getTime() - new Date(a.lastMessageAt ?? a.createdAt).getTime();

const EMPTY_UNREAD: UnreadCounts = { channels: {}, servers: {}, mentions: { channels: {}, servers: {} } };

/** what a block takes away in a one-to-one conversation; reading is untouched */
const BLOCKED_PERMISSIONS = new Set<ChannelPermission>([
  "send_messages",
  "add_reactions",
  "upload_files",
  "create_polls",
]);

// what a timed-out member loses, mirroring the server's enforcement
const TIMEOUT_DENIED_PERMISSIONS = new Set<ChannelPermission>([
  "send_messages",
  "add_reactions",
  "upload_files",
  "create_polls",
  "connect",
  "speak",
  "video",
  "stream",
]);

/** move one channel's count, keeping its server's rolled-up total in step */
function adjustCounts(
  previous: Counts,
  channelId: number,
  next: number | ((before: number) => number),
  owner: number | null | undefined,
): Counts {
  const before = previous.channels[channelId] ?? 0;
  const after = Math.max(0, typeof next === "function" ? next(before) : next);
  if (after === before) return previous;
  const servers =
    typeof owner === "number"
      ? { ...previous.servers, [owner]: Math.max(0, (previous.servers[owner] ?? 0) + after - before) }
      : previous.servers;
  return { channels: { ...previous.channels, [channelId]: after }, servers };
}

/** The lists kept on the phone, so the next start shows them before the instance answers (lib/diskCache). */
interface KeptLists {
  servers: IServer[];
  privateChannels: IChannel[];
  channelsByServer: Record<number, ServerChannels | undefined>;
  friends: IFriendship[];
  incomingRequests: IFriendship[];
  outgoingRequests: IFriendship[];
}

export function DataProvider({ children }: { children: React.ReactNode }) {
  const { user, instanceUrl, updateUser } = useSession();
  const { socket } = useSocket();
  const userId = user?.id ?? null;

  const [servers, setServers] = useState<IServer[]>([]);
  const [serversLoaded, setServersLoaded] = useState(false);
  const [privateChannels, setPrivateChannels] = useState<IChannel[]>([]);
  const [privateLoaded, setPrivateLoaded] = useState(false);
  const [friends, setFriends] = useState<IFriendship[]>([]);
  const [incomingRequests, setIncomingRequests] = useState<IFriendship[]>([]);
  const [outgoingRequests, setOutgoingRequests] = useState<IFriendship[]>([]);
  const [friendsLoaded, setFriendsLoaded] = useState(false);
  const [friendsError, setFriendsError] = useState<string | null>(null);
  const friendsRequestRef = useRef(0);
  const [channelsByServer, setChannelsByServer] = useState<Record<number, ServerChannels | undefined>>({});
  const [unread, setUnread] = useState<UnreadCounts>(EMPTY_UNREAD);
  const [selectedServerId, setSelectedServerId] = useState<number | null>(null);

  // what was kept from last time, shown until the instance answers (unread counts are always asked for)
  const keptLists = useMemo(
    () => (instanceUrl && userId !== null ? jsonCache<KeptLists>("home", { instanceUrl, userId }) : null),
    [instanceUrl, userId],
  );
  // which lists the instance has answered for this account, so a late read of the kept copy leaves them be
  const answered = useRef({ servers: false, privateChannels: false, friends: false });
  // once the kept copy has been read, what is shown may be kept in its place
  const keptRead = useRef(false);
  // servers whose channels have been asked for this session
  const channelsAsked = useRef(new Set<number>());
  // a load that failed, as when starting offline, is tried again once connected
  const loadFailed = useRef(false);

  // read inside socket handlers, which are registered once
  const activeChannelRef = useRef<number | null>(null);
  const privateChannelsRef = useRef(privateChannels);
  privateChannelsRef.current = privateChannels;
  const channelsByServerRef = useRef(channelsByServer);
  channelsByServerRef.current = channelsByServer;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const instanceUrlRef = useRef(instanceUrl);
  instanceUrlRef.current = instanceUrl;
  const accountScopeRef = useRef({ userId, instanceUrl });
  if (accountScopeRef.current.userId !== userId || accountScopeRef.current.instanceUrl !== instanceUrl)
    accountScopeRef.current = { userId, instanceUrl };
  const updateServer = useCallback(async (serverId: number, changes: Parameters<typeof api.server.updateServer>[1]) => {
    const account = accountScopeRef.current;
    if (account.userId === null) throw new Error("Sign in to update a server.");
    const response = await api.server.updateServer(serverId, changes);
    if (account !== accountScopeRef.current) throw new Error("The account changed.");
    setServers((previous) =>
      previous.map((server) => (server.id === serverId ? { ...server, ...response.server } : server)),
    );
    return response.server;
  }, []);
  const updateChannel = useCallback(
    async (channel: IChannel, changes: Parameters<typeof api.channel.updateChannel>[2]) => {
      if (channel.serverId === null) throw new Error("Only server channels have these settings.");
      const accountId = userIdRef.current;
      const owner = instanceUrlRef.current;
      const response = await api.channel.updateChannel(channel.serverId, channel.id, changes);
      if (accountId !== userIdRef.current || owner !== instanceUrlRef.current) throw new Error("The account changed.");
      setChannelsByServer((previous) => {
        const entry = previous[channel.serverId!];
        if (!entry) return previous;
        return {
          ...previous,
          [channel.serverId!]: {
            ...entry,
            channels: entry.channels.map((item) => (item.id === channel.id ? response.channel : item)),
          },
        };
      });
      return response.channel;
    },
    [],
  );
  // the last message each channel was marked read up to, so scrolling doesn't repeat the request
  const markedReadRef = useRef<Record<number, number>>({});
  const unreadRequestVersionRef = useRef(0);
  const unreadActivityVersionRef = useRef(0);
  const unreadRequestsInFlightRef = useRef(0);
  const latestReadCountsRef = useRef<Record<number, { version: number; unread?: number; mentions?: number }>>({});
  const unreadRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const serverIdOfChannel = useCallback((channelId: number): number | null | undefined => {
    if (privateChannelsRef.current.some((channel) => channel.id === channelId)) return null;
    for (const [serverId, entry] of Object.entries(channelsByServerRef.current)) {
      if (entry?.channels.some((channel) => channel.id === channelId)) return Number(serverId);
    }
    return undefined;
  }, []);

  const loadServers = useCallback(async () => {
    const account = accountScopeRef.current;
    try {
      const response = await api.server.getUserServers();
      // the server last opened on this device comes back first, if it's still there
      const remembered =
        account.instanceUrl && account.userId !== null
          ? await storage.getLastServerId(account.instanceUrl, account.userId)
          : null;
      if (account !== accountScopeRef.current) return;
      const has = (serverId: number | null) =>
        serverId !== null && response.servers.some((server) => server.id === serverId);
      answered.current.servers = true;
      setServers(response.servers);
      setSelectedServerId((current) =>
        has(current) ? current : has(remembered) ? remembered : (response.servers[0]?.id ?? null),
      );
    } catch (error) {
      if (account !== accountScopeRef.current) return;
      loadFailed.current = true;
      console.warn("failed to load servers", error);
    } finally {
      if (account === accountScopeRef.current) setServersLoaded(true);
    }
  }, []);

  const loadPrivateChannels = useCallback(async () => {
    try {
      const response = await api.channel.getPrivateChannels();
      answered.current.privateChannels = true;
      setPrivateChannels([...response.channels].sort(byRecentActivity));
    } catch (error) {
      loadFailed.current = true;
      console.warn("failed to load direct messages", error);
    } finally {
      setPrivateLoaded(true);
    }
  }, []);

  const loadFriends = useCallback(async () => {
    const request = ++friendsRequestRef.current;
    const account = userIdRef.current;
    const instance = instanceUrlRef.current;
    const current = () =>
      request === friendsRequestRef.current && account === userIdRef.current && instance === instanceUrlRef.current;
    try {
      const [accepted, incoming, outgoing] = await Promise.all([
        api.friends.getFriends(),
        api.friends.getIncomingFriendRequests(),
        api.friends.getOutgoingFriendRequests(),
      ]);
      if (!current()) return;
      answered.current.friends = true;
      setFriends(accepted.friendships);
      setIncomingRequests(incoming.requests);
      setOutgoingRequests(outgoing.requests);
      setFriendsError(null);
    } catch (error) {
      if (!current()) return;
      loadFailed.current = true;
      setFriendsError(toApiErrorResponse(error).message || "Couldn't load your friends. Try again.");
    } finally {
      if (current()) setFriendsLoaded(true);
    }
  }, []);

  const searchUsers = useCallback(async (query: string) => {
    const response = await api.user.searchUsers(query.trim());
    return response.users.filter((person) => person.id !== userIdRef.current && !person.isBot);
  }, []);

  const changeFriendship = useCallback(
    async (action: () => Promise<unknown>) => {
      const account = userIdRef.current;
      const instance = instanceUrlRef.current;
      await action();
      if (account !== userIdRef.current || instance !== instanceUrlRef.current) return;
      await loadFriends();
    },
    [loadFriends],
  );
  const sendFriendRequest = useCallback(
    (userGuid: string) => changeFriendship(() => api.friends.sendFriendRequest(userGuid)),
    [changeFriendship],
  );
  const acceptFriendRequest = useCallback(
    (friendshipId: number) => changeFriendship(() => api.friends.acceptFriendRequest(friendshipId)),
    [changeFriendship],
  );
  const rejectFriendRequest = useCallback(
    (friendshipId: number) => changeFriendship(() => api.friends.rejectFriendRequest(friendshipId)),
    [changeFriendship],
  );
  const cancelFriendRequest = useCallback(
    (friendshipId: number) => changeFriendship(() => api.friends.removeFriendship(friendshipId)),
    [changeFriendship],
  );
  const createPrivateChannel = useCallback(async (userGuids: string[]) => {
    const account = userIdRef.current;
    const instance = instanceUrlRef.current;
    const response = await api.channel.createPrivateChannel({ userGuids: [...new Set(userGuids)] });
    if (account !== userIdRef.current || instance !== instanceUrlRef.current) {
      throw new Error("Your account changed. Open the conversation from your current account.");
    }
    // Merge the response immediately, even when the socket notification arrives later.
    setPrivateChannels((previous) =>
      [response.channel, ...previous.filter((channel) => channel.id !== response.channel.id)].sort(byRecentActivity),
    );
    return response.channel.id;
  }, []);

  const loadUnread = useCallback(async () => {
    const requestVersion = ++unreadRequestVersionRef.current;
    const activityAtStart = unreadActivityVersionRef.current;
    unreadRequestsInFlightRef.current++;
    try {
      const response = await api.read.getChannelUnreadCounts();
      if (requestVersion !== unreadRequestVersionRef.current) return;
      let counts: Counts = {
        channels: response.unreadCounts ?? {},
        servers: response.serverUnreadCounts ?? {},
      };
      let mentions: Counts = { channels: response.mentionCounts ?? {}, servers: response.serverMentionCounts ?? {} };
      for (const [id, update] of Object.entries(latestReadCountsRef.current)) {
        if (update.version <= activityAtStart) continue;
        const channelId = Number(id);
        const owner = serverIdOfChannel(channelId);
        if (update.unread !== undefined) counts = adjustCounts(counts, channelId, update.unread, owner);
        if (update.mentions !== undefined) mentions = adjustCounts(mentions, channelId, update.mentions, owner);
      }
      setUnread({ ...counts, mentions });
    } catch (error) {
      console.warn("failed to load unread counts", error);
    } finally {
      unreadRequestsInFlightRef.current--;
    }
  }, [serverIdOfChannel]);

  const scheduleUnreadRefresh = useCallback(() => {
    if (unreadRefreshTimerRef.current !== null) return;
    const refreshWhenReady = () => {
      if (unreadRequestsInFlightRef.current > 0) {
        unreadRefreshTimerRef.current = setTimeout(refreshWhenReady, 750);
        return;
      }
      unreadRefreshTimerRef.current = null;
      void loadUnread();
    };
    unreadRefreshTimerRef.current = setTimeout(refreshWhenReady, 750);
  }, [loadUnread]);

  useEffect(
    () => () => {
      if (unreadRefreshTimerRef.current !== null) clearTimeout(unreadRefreshTimerRef.current);
    },
    [],
  );

  const loadServerChannels = useCallback(async (serverId: number) => {
    const account = accountScopeRef.current;
    channelsAsked.current.add(serverId);
    try {
      const response = await api.server.getServerChannels(serverId);
      if (account !== accountScopeRef.current) return;
      setChannelsByServer((previous) => ({
        ...previous,
        [serverId]: { channels: response.channels, categories: response.categories },
      }));
    } catch (error) {
      if (account !== accountScopeRef.current) return;
      // asked for again the next time the server is shown
      channelsAsked.current.delete(serverId);
      console.warn("failed to load channels", serverId, error);
    }
  }, []);

  const refresh = useCallback(async () => {
    loadFailed.current = false;
    const loadedServerIds = Object.keys(channelsByServerRef.current).map(Number);
    await Promise.all([
      loadServers(),
      loadPrivateChannels(),
      loadFriends(),
      loadUnread(),
      ...loadedServerIds.map((serverId) => loadServerChannels(serverId)),
    ]);
  }, [loadServers, loadPrivateChannels, loadFriends, loadUnread, loadServerChannels]);

  // a new account (or a sign-out) starts from nothing
  useEffect(() => {
    setServers([]);
    setServersLoaded(false);
    setPrivateChannels([]);
    setPrivateLoaded(false);
    setFriends([]);
    setIncomingRequests([]);
    setOutgoingRequests([]);
    setFriendsLoaded(false);
    setFriendsError(null);
    friendsRequestRef.current++;
    setChannelsByServer({});
    setUnread(EMPTY_UNREAD);
    setSelectedServerId(null);
    markedReadRef.current = {};
    unreadRequestVersionRef.current++;
    latestReadCountsRef.current = {};
    if (unreadRefreshTimerRef.current !== null) clearTimeout(unreadRefreshTimerRef.current);
    unreadRefreshTimerRef.current = null;
    answered.current = { servers: false, privateChannels: false, friends: false };
    keptRead.current = false;
    channelsAsked.current = new Set();
    loadFailed.current = false;
    if (userId !== null && instanceUrl && keptLists) {
      // what was kept from last time, for each list the instance hasn't answered yet
      const account = accountScopeRef.current;
      void Promise.all([keptLists.get("lists"), storage.getLastServerId(instanceUrl, userId)])
        .then(([kept, remembered]) => {
          if (account !== accountScopeRef.current) return;
          keptRead.current = true;
          if (!kept) return;
          if (!answered.current.servers) {
            setServers(kept.servers);
            setServersLoaded(true);
            setSelectedServerId(
              (current) =>
                current ??
                (kept.servers.some((server) => server.id === remembered) ? remembered : (kept.servers[0]?.id ?? null)),
            );
          }
          if (!answered.current.privateChannels) {
            setPrivateChannels(kept.privateChannels);
            setPrivateLoaded(true);
          }
          if (!answered.current.friends) {
            setFriends(kept.friends);
            setIncomingRequests(kept.incomingRequests);
            setOutgoingRequests(kept.outgoingRequests);
            setFriendsLoaded(true);
          }
          // a server's channels already answered stay as they are
          setChannelsByServer((current) => ({ ...kept.channelsByServer, ...current }));
        })
        .catch(() => {
          if (account === accountScopeRef.current) keptRead.current = true;
        });
    }
    if (userId !== null) void refresh();
    // refresh only reads refs for what to reload, so it's safe to leave out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, instanceUrl]);

  // the selected server's channels are fetched the first time it's shown, even when kept from last time
  useEffect(() => {
    if (selectedServerId !== null && !channelsAsked.current.has(selectedServerId)) {
      void loadServerChannels(selectedServerId);
    }
  }, [selectedServerId, loadServerChannels]);

  // kept for the next start once last time's copy has been read, so an empty list never replaces it
  useEffect(() => {
    if (!keptLists || !keptRead.current) return;
    keptLists.set("lists", { servers, privateChannels, channelsByServer, friends, incomingRequests, outgoingRequests });
  }, [keptLists, servers, privateChannels, channelsByServer, friends, incomingRequests, outgoingRequests]);

  const setChannelUnread = useCallback(
    (
      channelId: number,
      next: { unread?: number | ((before: number) => number); mentions?: number | ((before: number) => number) },
      serverId?: number | null,
      fromMessage = false,
    ) => {
      unreadActivityVersionRef.current++;
      if (!fromMessage) {
        latestReadCountsRef.current[channelId] = {
          version: unreadActivityVersionRef.current,
          unread: typeof next.unread === "number" ? next.unread : undefined,
          mentions: typeof next.mentions === "number" ? next.mentions : undefined,
        };
      }
      setUnread((previous) => {
        const owner = serverId === undefined ? serverIdOfChannel(channelId) : serverId;
        const counts = next.unread === undefined ? previous : adjustCounts(previous, channelId, next.unread, owner);
        const mentions =
          next.mentions === undefined
            ? previous.mentions
            : adjustCounts(previous.mentions, channelId, next.mentions, owner);
        if (counts === previous && mentions === previous.mentions) return previous;
        return { channels: counts.channels, servers: counts.servers, mentions };
      });
      // A channel in an unopened server has no local ownership lookup yet.
      // Reconcile its server's total promptly, including reads from other devices.
      scheduleUnreadRefresh();
    },
    [serverIdOfChannel, scheduleUnreadRefresh],
  );

  useEffect(() => {
    let reconnecting = false;

    const unsubscribe = [
      // anything could have happened while disconnected
      socket.on("connect", () => {
        if (reconnecting || loadFailed.current) void refresh();
        reconnecting = true;
      }),

      socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, (payload: { message?: IMessage }) => {
        const message = payload?.message;
        if (!message) return;

        const known = privateChannelsRef.current.some((channel) => channel.id === message.channelId);
        // live messages carry serverId, null for a direct message
        const isPrivate = known || message.serverId === null;
        if (isPrivate) {
          if (!known) {
            void loadPrivateChannels();
          } else {
            setPrivateChannels((previous) =>
              previous
                .map((channel) =>
                  channel.id === message.channelId
                    ? {
                        ...channel,
                        lastMessageAt: new Date(message.createdAt).toISOString(),
                        lastMessage: {
                          id: message.id,
                          content: message.content,
                          createdBy: message.createdBy,
                          createdAt: new Date(message.createdAt).toISOString(),
                          hasMedia: (message.media?.length ?? 0) > 0,
                        },
                      }
                    : channel,
                )
                .sort(byRecentActivity),
            );
          }
        }

        const me = userIdRef.current;
        if (me !== null && message.channelId !== activeChannelRef.current && isUnreadMessageFor(message, me)) {
          setChannelUnread(
            message.channelId,
            {
              unread: (count) => count + 1,
              mentions: isMentionFor(message, me) ? (count) => count + 1 : undefined,
            },
            isPrivate ? null : (message.serverId ?? undefined),
            true,
          );
        }
      }),

      socket.on(SocketEventType.CHANNEL_READ_STATE_UPDATED, (payload: Partial<ChannelReadStateUpdatedEvent>) => {
        const channelId = Number(payload?.channelId);
        if (!channelId) return;
        setChannelUnread(channelId, {
          unread: Number(payload.unreadCount ?? 0),
          mentions: Number(payload.mentionCount ?? 0),
        });
      }),

      socket.on(SocketEventType.CHANNEL_PRIVATE_CREATED, (payload: { channel?: IChannel }) => {
        const channel = payload?.channel;
        if (!channel) return;
        setPrivateChannels((previous) =>
          previous.some((entry) => entry.id === channel.id) ? previous : [channel, ...previous].sort(byRecentActivity),
        );
      }),

      ...[SocketEventType.FRIEND_REQUEST, SocketEventType.FRIEND_ACCEPT, SocketEventType.FRIEND_REMOVE].map((event) =>
        socket.on(event, () => void loadFriends()),
      ),

      // already filtered to what this user can see
      socket.on(
        SocketEventType.SERVER_CHANNELS_UPDATED,
        (payload: { serverId?: number; channels?: IChannel[]; categories?: IChannelCategory[] }) => {
          const serverId = Number(payload?.serverId);
          if (!serverId || !payload.channels || !payload.categories) return;
          setChannelsByServer((previous) => ({
            ...previous,
            [serverId]: { channels: payload.channels!, categories: payload.categories! },
          }));
        },
      ),

      // presence shown beside direct messages and in member lists
      socket.on(SocketEventType.USER_STATUS, (payload: IUserStatusUpdate) => {
        const statusUserId = Number(payload?.userId);
        if (!statusUserId || !payload.activeStatus) return;
        const presence = {
          activeStatus: payload.activeStatus,
          mobilePlatform: payload.activeStatus === "online" ? (payload.mobilePlatform ?? null) : null,
          statusMessage: payload.statusMessage ?? null,
          statusEmoji: payload.statusEmoji ?? null,
        };
        setFriends((previous) =>
          previous.map((friendship) =>
            friendship.user.id === statusUserId
              ? { ...friendship, user: { ...friendship.user, ...presence } }
              : friendship,
          ),
        );
        // your own, set here or on another device
        if (statusUserId === userIdRef.current) {
          updateUser(presence);
        }
        setServers((previous) =>
          previous.map((server) =>
            server.members?.some((member) => member.userId === statusUserId)
              ? {
                  ...server,
                  members: server.members.map((member) =>
                    member.userId === statusUserId ? { ...member, user: { ...member.user, ...presence } } : member,
                  ),
                }
              : server,
          ),
        );
        setPrivateChannels((previous) =>
          previous.map((channel) =>
            channel.members?.some((member) => member.userId === statusUserId)
              ? {
                  ...channel,
                  members: channel.members.map((member) =>
                    member.userId === statusUserId ? { ...member, user: { ...member.user, ...presence } } : member,
                  ),
                }
              : channel,
          ),
        );
      }),

      // Public account changes redraw existing user rows and older message authors too.
      socket.on(SocketEventType.USER_PROFILE_UPDATED, (payload: IUserProfileUpdatedEvent) => {
        const changed = payload?.user;
        if (!changed?.id || changed.id !== payload.userId) return;
        setFriends((previous) =>
          previous.map((friendship) =>
            friendship.user.id === changed.id
              ? { ...friendship, user: { ...friendship.user, ...changed } }
              : friendship,
          ),
        );
        if (changed.id === userIdRef.current) updateUser(changed);
        setServers((previous) =>
          previous.map((server) =>
            server.members?.some((member) => member.userId === changed.id)
              ? {
                  ...server,
                  members: server.members.map((member) =>
                    member.userId === changed.id ? { ...member, user: { ...member.user, ...changed } } : member,
                  ),
                }
              : server,
          ),
        );
        setPrivateChannels((previous) =>
          previous.map((channel) =>
            channel.members?.some((member) => member.userId === changed.id)
              ? {
                  ...channel,
                  members: channel.members.map((member) =>
                    member.userId === changed.id ? { ...member, user: { ...member.user, ...changed } } : member,
                  ),
                }
              : channel,
          ),
        );
      }),

      // your own account changed, from preferences saved on another device to an admin's edit
      socket.on(SocketEventType.USER_UPDATE, (payload: { user?: Partial<IUserOwn> }) => {
        if (payload?.user && payload.user.id === userIdRef.current) updateUser(payload.user);
      }),

      // sent only to the members whose access to the server may have changed
      socket.on(SocketEventType.USER_PERMISSIONS_CHANGED, () => void refresh()),

      // the server list carries members and nicknames, so it's re-read for any of these
      ...[
        SocketEventType.SERVER_JOINED,
        SocketEventType.SERVER_UPDATED,
        SocketEventType.SERVER_DELETED,
        SocketEventType.SERVER_MEMBER_JOINED,
        SocketEventType.SERVER_MEMBER_LEFT,
        SocketEventType.SERVER_MEMBER_UPDATED,
        SocketEventType.SERVER_ROLES_UPDATED,
        SocketEventType.SERVER_MEMBER_ROLES_UPDATED,
      ].map((event) => socket.on(event, () => void loadServers())),
    ];

    return () => unsubscribe.forEach((off) => off());
  }, [
    socket,
    refresh,
    loadServers,
    loadPrivateChannels,
    loadFriends,
    loadServerChannels,
    setChannelUnread,
    updateUser,
  ]);

  const findChannel = useCallback(
    (channelId: number) => {
      const direct = privateChannels.find((channel) => channel.id === channelId);
      if (direct) return direct;
      for (const entry of Object.values(channelsByServer)) {
        const found = entry?.channels.find((channel) => channel.id === channelId);
        if (found) return found;
      }
      return undefined;
    },
    [privateChannels, channelsByServer],
  );

  const can = useCallback(
    (permission: ChannelPermission, channel: IChannel | undefined) => {
      if (!user || !channel) return false;
      // a block, or the other person's "Who can message me", closes a one-to-one conversation
      if (channel.messagingRefusal && BLOCKED_PERMISSIONS.has(permission)) return false;

      if (channel.type === ChannelType.PRIVATE) {
        const membership = channel.members?.find((member) => member.userId === user.id);
        if (!membership) return false;
        // the same fixed table the server enforces
        return hasChannelPermission(privateChannelPermissions(membership.role), permission);
      }

      const server = servers.find((entry) => entry.id === channel.serverId);
      if (!server) return false;
      if (server.createdBy === user.id) return true;

      const timeoutUntil = server.members?.find((member) => member.userId === user.id)?.timeoutUntil;
      if (TIMEOUT_DENIED_PERMISSIONS.has(permission) && timeoutUntil && new Date(timeoutUntil).getTime() > Date.now()) {
        return false;
      }

      // the server works each channel's mask out for us and sends it along
      if (channel.permissions === undefined) return permission === "view_channel";
      return hasChannelPermission(parsePermissionMask(channel.permissions), permission);
    },
    [user, servers],
  );

  const selectServer = useCallback((serverId: number) => {
    setSelectedServerId(serverId);
    if (instanceUrlRef.current && userIdRef.current !== null) {
      void storage.setLastServerId(instanceUrlRef.current, userIdRef.current, serverId);
    }
  }, []);

  const displayName = useCallback(
    (memberId: number, serverId: number | null, fallback?: NameSource | null) => {
      if (serverId !== null) {
        const member = servers
          .find((server) => server.id === serverId)
          ?.members?.find((entry) => entry.userId === memberId);
        if (member) return member.nickname || userDisplayName(member.user);
      }
      if (fallback) return userDisplayName(fallback);
      for (const channel of privateChannels) {
        const member = channel.members?.find((entry) => entry.userId === memberId);
        if (member) return userDisplayName(member.user);
      }
      return memberId === user?.id ? userDisplayName(user) : "Unknown user";
    },
    [servers, privateChannels, user],
  );

  const findUser = useCallback(
    (memberId: number, serverId: number | null): IUserFull | null => {
      if (user?.id === memberId) return user;
      if (serverId !== null) {
        const member = servers
          .find((server) => server.id === serverId)
          ?.members?.find((entry) => entry.userId === memberId);
        if (member) return member.user;
      }
      for (const channel of privateChannels) {
        const member = channel.members?.find((entry) => entry.userId === memberId);
        if (member) return member.user;
      }
      const friend = friends.find((friendship) => friendship.user.id === memberId)?.user;
      return friend && "activeStatus" in friend ? (friend as IUserFull) : null;
    },
    [servers, privateChannels, friends, user],
  );

  // everyone this account can be in a call with is in one of these lists
  const heldGuids = useRef<UserGuids>(new Map());
  const guids = useMemo(() => {
    function* everyone() {
      for (const server of servers) for (const member of server.members ?? []) yield member.user;
      for (const channel of privateChannels) for (const member of channel.members ?? []) yield member.user;
      for (const friendship of friends) yield friendship.user;
      yield user;
    }
    return (heldGuids.current = userGuids(everyone(), heldGuids.current));
  }, [servers, privateChannels, friends, user]);
  const userIdByGuid = useCallback((guid: string) => guids.get(guid) ?? null, [guids]);

  const setActiveChannel = useCallback((channelId: number | null) => {
    activeChannelRef.current = channelId;
  }, []);

  const isActiveChannel = useCallback((channelId: number) => activeChannelRef.current === channelId, []);

  const markRead = useCallback(
    (channelId: number, messageId: number) => {
      if (messageId <= 0 || (markedReadRef.current[channelId] ?? 0) >= messageId) return;
      markedReadRef.current[channelId] = messageId;
      setChannelUnread(channelId, { unread: 0, mentions: 0 });
      api.read
        .updateReadPosition(channelId, messageId)
        .then((response) => {
          if (response.channelRead) {
            setChannelUnread(channelId, {
              unread: response.channelRead.unreadCount ?? 0,
              mentions: response.channelRead.mentionCount ?? 0,
            });
          }
        })
        .catch((error) => {
          delete markedReadRef.current[channelId];
          console.warn("failed to mark read", channelId, error);
          void loadUnread();
        });
    },
    [setChannelUnread, loadUnread],
  );

  const markChannelRead = useCallback(
    async (channelId: number) => {
      const beforeRequest = unreadActivityVersionRef.current;
      const response = await api.read.markAllAsRead(channelId);
      if (beforeRequest !== unreadActivityVersionRef.current) {
        await loadUnread();
        return;
      }
      setChannelUnread(channelId, {
        unread: response.channelRead?.unreadCount ?? 0,
        mentions: response.channelRead?.mentionCount ?? 0,
      });
    },
    [setChannelUnread, loadUnread],
  );

  const markServerRead = useCallback(
    async (serverId: number) => {
      const beforeRequest = unreadActivityVersionRef.current;
      const response = await api.read.markServerAsRead(serverId);
      if (beforeRequest === unreadActivityVersionRef.current) {
        for (const channelId of response.channelIds) setChannelUnread(channelId, { unread: 0, mentions: 0 }, serverId);
      }
      await loadUnread();
    },
    [setChannelUnread, loadUnread],
  );

  const value = useMemo<DataValue>(
    () => ({
      updateServer,
      updateChannel,
      servers,
      serversLoaded,
      privateChannels,
      privateLoaded,
      friends,
      incomingRequests,
      outgoingRequests,
      friendsLoaded,
      friendsError,
      loadFriends,
      searchUsers,
      sendFriendRequest,
      acceptFriendRequest,
      rejectFriendRequest,
      cancelFriendRequest,
      createPrivateChannel,
      channelsByServer,
      unread,
      selectedServerId,
      selectServer,
      loadServerChannels,
      refresh,
      findChannel,
      can,
      displayName,
      findUser,
      userIdByGuid,
      setActiveChannel,
      isActiveChannel,
      markRead,
      markChannelRead,
      markServerRead,
    }),
    [
      updateServer,
      updateChannel,
      servers,
      serversLoaded,
      privateChannels,
      privateLoaded,
      friends,
      incomingRequests,
      outgoingRequests,
      friendsLoaded,
      friendsError,
      loadFriends,
      searchUsers,
      sendFriendRequest,
      acceptFriendRequest,
      rejectFriendRequest,
      cancelFriendRequest,
      createPrivateChannel,
      channelsByServer,
      unread,
      selectedServerId,
      selectServer,
      loadServerChannels,
      refresh,
      findChannel,
      can,
      displayName,
      findUser,
      userIdByGuid,
      setActiveChannel,
      isActiveChannel,
      markRead,
      markChannelRead,
      markServerRead,
    ],
  );

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export function useData(): DataValue {
  const context = useContext(DataContext);
  if (!context) throw new Error("useData must be used within DataProvider");
  return context;
}
