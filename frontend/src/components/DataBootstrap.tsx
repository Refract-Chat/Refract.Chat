import React, { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { ChannelType, type IChannel } from "@refract-chat/sdk";

import { useAuth } from "../contexts/AuthContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { useSocket } from "../contexts/SocketContext";
import { useHoldOpenChannel } from "../hooks/useMessages";
import { useOpenChannelNsfwGate } from "../hooks/useNsfwGate";
import { firstShownChannel } from "../lib/channelLayout";
import {
  currentAccount,
  readLastPlace,
  rememberedChannel,
  rememberedServer,
  rememberServerPlace,
} from "../lib/lastPlace";
import { appStore } from "../lib/stores/appStore";
import { channelMemberStore } from "../lib/stores/channelMemberStore";
import { channelStore, NO_CHANNELS } from "../lib/stores/channelStore";
import { conversationStore } from "../lib/stores/conversationStore";
import { emojiStore } from "../lib/stores/emojiStore";
import { friendStore } from "../lib/stores/friendStore";
import { instanceStore } from "../lib/stores/instanceStore";
import { liveChannelStore } from "../lib/stores/liveChannelStore";
import { messageStore } from "../lib/stores/messageStore";
import { peerStore } from "../lib/stores/peerStore";
import { roleStore } from "../lib/stores/roleStore";
import { selectionStore } from "../lib/stores/selectionStore";
import { serverMemberStore } from "../lib/stores/serverMemberStore";
import { serverStore } from "../lib/stores/serverStore";
import { unreadStore } from "../lib/stores/unreadStore";
import { voiceAccessStore } from "../lib/stores/voiceAccessStore";
import { DataStoresBridge } from "./DataStoresBridge";
import { PendingApprovalsBridge } from "./PendingApprovalsBridge";
import { SelfUserBridge } from "./SelfUserBridge";
import { UnreadBridge } from "./UnreadBridge";

/**
 * Starts the signed-in user's data and keeps it following what is open. The
 * data itself is the stores' (lib/stores, website/src/docs/internals/frontend/data-stores.md); this
 * loads the workspace, the open server and the open channel, joins the open
 * channel's room, and mounts the bridge that feeds every store from the
 * socket. It provides nothing: readers subscribe to the stores.
 */
export function DataBootstrap({ children }: { children: React.ReactNode }) {
  const { user, token } = useAuth();
  const userId = user?.id ?? null;
  const { serverId, channelId } = useSyncExternalStore(selectionStore.subscribe, selectionStore.get);

  useSelectionFollowers();
  useWorkspaceLoad(userId);
  useOpenServerLoad(serverId, userId, token);
  useOpenChannel(serverId, channelId, userId, token);

  return (
    <>
      {/* mounted here, so every tree with data has its stores kept current */}
      <DataStoresBridge />
      {/* what the unread store needs from React: notification settings and the badge preference */}
      <UnreadBridge />
      {/* after the stores' bridge, which empties them when the account changes */}
      <SelfUserBridge />
      <PendingApprovalsBridge />
      {children}
    </>
  );
}

/** what follows from leaving a server or conversation, losing voice access, or someone opening a channel */
function useSelectionFollowers() {
  const { preferences } = usePreferences();
  const alwaysShowNsfwRef = useRef(!!preferences.alwaysShowNsfwChannels);
  alwaysShowNsfwRef.current = !!preferences.alwaysShowNsfwChannels;

  // a server left the list - left, deleted, or no longer visible (see serverStore.onLeave):
  // step out of it if it is the one open, and its channels and roles go, so nothing reopens it
  useEffect(
    () =>
      serverStore.onLeave((serverId) => {
        if (selectionStore.serverId() === serverId) {
          selectionStore.setServer(null);
          selectionStore.setChannel(null);
        }
        channelStore.drop(serverId);
        roleStore.drop(serverId);
        void unreadStore.refresh();
      }),
    [],
  );

  // a hidden voice channel this user was moved into, open when the access ended
  // (lib/stores/voiceAccessStore closes it): its messages go too
  useEffect(() => voiceAccessStore.onRevoke((channelId) => messageStore.drop(channelId)), []);

  // this user left a direct message or group, here or elsewhere: it closes if it was open
  useEffect(
    () =>
      conversationStore.onLeave((channelId) => {
        if (selectionStore.channelId() === channelId) selectionStore.setChannel(null);
        messageStore.drop(channelId);
      }),
    [],
  );

  // Someone opened a server or channel (lib/stores/selectionStore): a channel opened can have its
  // history read afresh. Their consent to an 18+ channel was for that one alone (selectionStore ends it).
  useEffect(
    () =>
      selectionStore.onSelect(({ channelId: id, refreshHistory }) => {
        if (id === undefined || id === null) return;
        const warned = !!channelStore.channel(id)?.isNsfw && !alwaysShowNsfwRef.current;
        if (refreshHistory) {
          channelMemberStore.invalidate(id);
          // a warned channel loads once the warning is accepted, and afresh then
          if (warned) messageStore.drop(id);
          else void messageStore.reload(id);
        }
        // clear the badge on the way in rather than waiting for the read position
        // to be posted, which only happens once messages have rendered and scrolled
        if (!warned) unreadStore.clearBadge(id);
      }),
    [],
  );
}

/** the workspace: instance, emoji, people, servers, conversations, calls and friends, then where they were */
function useWorkspaceLoad(userId: number | null) {
  const startup = useSyncExternalStore(appStore.subscribe, appStore.startup.get);
  const initializedUserIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!userId) {
      initializedUserIdRef.current = null;
      appStore.startup.set({ error: null, loading: false });
      appStore.serverLoad.set({ error: null });
      return;
    }

    if (startup.version === 0 && initializedUserIdRef.current === userId) {
      return;
    }

    initializedUserIdRef.current = userId;
    let cancelled = false;

    const init = async () => {
      appStore.startup.set({ error: null, loading: true });

      try {
        // load instance configuration
        try {
          await instanceStore.load();
          if (cancelled) return;
        } catch (err) {
          console.debug("failed to load instance details, falling back to defaults", err);
          instanceStore.resetAfterFailure();
        }

        // custom emoji are needed to render reactions and `:name:` in content
        await emojiStore.load();
        if (cancelled) return;

        // unread badges are wanted on first paint, but a failure here must not
        // stop the workspace loading
        void unreadStore.refresh();

        // muting and status masking are read while rendering every user row,
        // so they need to be in hand before the first list is drawn
        await peerStore.load();
        if (cancelled) return;

        // servers with their members and the people in them, direct messages and groups
        // (lib/stores/conversationStore) and friends (lib/stores/friendStore), together; none
        // needs another. A read of the server list the socket set off meanwhile may have overtaken this one
        const [loadedServers] = await Promise.all([
          serverStore.load(),
          conversationStore.load(),
          friendStore.loadFriends(),
        ]);
        if (cancelled) return;
        const serverList = loadedServers ?? serverStore.all();

        // calls already running in your conversations and servers; later changes arrive by socket
        void liveChannelStore.loadPrivate();
        void liveChannelStore.loadServers();

        // friend requests, which may fail on their own
        await friendStore.refreshRequests();
        if (cancelled) return;

        // open the server they were last in on this device, or else the first
        if (serverList.length > 0 && !selectionStore.serverId()) {
          const place = readLastPlace(currentAccount(userId));
          selectionStore.setServer(rememberedServer(place, serverList) ?? serverList[0].id);
        }

        appStore.startup.set({ loading: false });
      } catch (e) {
        if (cancelled) return;
        console.error("failed to initialize data", e);
        serverStore.clear();
        serverMemberStore.clear();
        roleStore.clear();
        conversationStore.clear();
        channelStore.clear();
        friendStore.clear();
        appStore.startup.set({
          error: "We couldn't load your workspace from the API. Check the connection and retry.",
          loading: false,
        });
      }
    };
    init();
    return () => {
      cancelled = true;
      initializedUserIdRef.current = null;
    };
  }, [userId, startup.version]);
}

/** the open server: its channels, roles and calls, then the channel to open in it */
function useOpenServerLoad(serverId: number | null, userId: number | null, token: string | null | undefined) {
  const serverLoad = useSyncExternalStore(appStore.subscribe, appStore.serverLoad.get);

  useEffect(() => {
    if (!serverId || !token || !userId) {
      // a load left on its way when the server was closed answers for nothing now
      appStore.serverLoad.set({ error: null, loading: false });
      return;
    }

    let cancelled = false;

    const loadServerData = async () => {
      appStore.serverLoad.set({ error: null, loading: true });
      try {
        // together: its channels and categories (lib/stores/channelStore), as read now or as a
        // queued layout save placed them; its roles, where a failure shows none without failing
        // the server; and who is in each of its calls. Only the channel to open needs the channels
        const [{ channels: loadedChannels, categories: loadedCategories }] = await Promise.all([
          channelStore.load(serverId),
          roleStore.load(serverId),
          liveChannelStore.loadServer(serverId),
        ]);
        if (cancelled) return;

        // auto-select first text channel if:
        // 1. no channel is selected
        // 2. current channel is not in this server's channel list
        // 3. current channel is a private channel (private type)
        if (cancelled) return;
        // opened something else before React reran this; whatever replaces it sets its own state
        if (selectionStore.serverId() !== serverId) {
          appStore.serverLoad.set({ loading: false });
          return;
        }
        const openChannelId = selectionStore.channelId();
        const currentInList = loadedChannels.find((c) => Number(c.id) === openChannelId);
        const currentIsPrivate = openChannelId !== null && !!conversationStore.get(openChannelId);

        if ((!currentInList || currentIsPrivate) && loadedChannels.length > 0) {
          // the one they had open here last, on this device, or the first text channel. Never a
          // voice channel: opening one joins its call (VoiceRejoinBridge offers that instead)
          const remembered = rememberedChannel(
            readLastPlace(currentAccount(userId)),
            serverId,
            loadedChannels.filter((c) => c.type !== ChannelType.SERVER_VOICE),
          );
          const defaultChannel = firstShownChannel(loadedChannels, loadedCategories);
          selectionStore.setChannel(remembered ?? defaultChannel?.id ?? null);
        }
        appStore.serverLoad.set({ loading: false });
      } catch (e) {
        if (cancelled) return;
        console.error("failed to load server data", e);
        appStore.serverLoad.set({
          error: "We couldn't load this server from the API. Check the connection and retry.",
          loading: false,
        });
      }
    };
    loadServerData();
    return () => {
      cancelled = true;
    };
  }, [serverId, token, userId, serverLoad.version]);
}

/** the open channel: its messages, its place if it goes, the place remembered, and its room */
function useOpenChannel(
  serverId: number | null,
  channelId: number | null,
  userId: number | null,
  token: string | null | undefined,
) {
  const { socket } = useSocket();
  // every server's channels and categories are lib/stores/channelStore's; this reads the open one's
  const openLayout = useSyncExternalStore(
    channelStore.subscribe,
    useCallback(() => channelStore.get(serverId ?? -1), [serverId]),
  );
  const channels = openLayout.channels;

  // its messages (lib/stores/messageStore), unless its 18+ warning stands
  const { blocked } = useOpenChannelNsfwGate(channels.find((channel) => channel.id === channelId));
  useHoldOpenChannel(channelId, !blocked);

  // a channel that left the open server's list - deleted, or no longer visible
  // to this user - is not left open: the first one shown takes its place
  const shownLayoutRef = useRef<{ serverId: number | null; channels: readonly IChannel[] }>({
    serverId: null,
    channels: NO_CHANNELS,
  });
  useEffect(() => {
    const previous = shownLayoutRef.current;
    shownLayoutRef.current = { serverId, channels };
    const openChannelId = selectionStore.channelId();
    if (previous.serverId !== serverId || openChannelId === null || !openLayout.loaded) return;
    if (!previous.channels.some((channel) => channel.id === openChannelId)) return;
    if (channels.some((channel) => channel.id === openChannelId)) return;
    selectionStore.setChannel(firstShownChannel(channels, openLayout.categories)?.id ?? null);
  }, [serverId, openLayout, channels]);

  // remember the server open, and the channel open in it, for the next start on this device;
  // not a voice channel, which would join its call again when opened
  useEffect(() => {
    if (!serverId || !userId) return;
    const channel = channels.find((item) => item.id === channelId);
    rememberServerPlace(
      currentAccount(userId),
      serverId,
      channel?.serverId === serverId && channel.type !== ChannelType.SERVER_VOICE ? channel.id : null,
    );
  }, [serverId, channelId, channels, userId]);

  // join the open channel's room, leaving the one before
  const prevChannelRef = useRef<number | null>(null);
  useEffect(() => {
    if (!token) {
      prevChannelRef.current = null;
      return;
    }

    const prev = prevChannelRef.current;
    if (prev && prev !== channelId) {
      socket.emit("channel:leave", { channelId: prev });
    }

    if (channelId) {
      socket.emit("channel:join", { channelId });
    }

    prevChannelRef.current = channelId ?? null;
  }, [channelId, socket, token]);
}
