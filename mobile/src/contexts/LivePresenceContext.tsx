import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import {
  api,
  applyLiveUpdate,
  applyRoomStarted,
  serverVoiceUsers,
  SocketEventType,
  type IChannelLive,
  type IChannelLiveUser,
  type LiveChannels,
} from "@refract-chat/sdk";

import { useSession } from "./SessionContext";
import { useSocket } from "./SocketContext";

interface LivePresenceValue {
  /** who the server says is in each call */
  live: LiveChannels;
  liveUsers: (channelId: number) => IChannelLiveUser[];
  serverLiveUsers: (serverId: number, knownChannelIds?: number[]) => IChannelLiveUser[];
  refreshLive: () => Promise<void>;
}

const LivePresenceContext = createContext<LivePresenceValue | null>(null);

const EMPTY: IChannelLiveUser[] = [];

// every event that carries a channel's record after a change, as the web's DataContext follows them
const LIVE_EVENTS = [
  SocketEventType.CHANNEL_PARTICIPANT_JOINED,
  SocketEventType.CHANNEL_LIVE_UPDATED,
  SocketEventType.CHANNEL_USER_AUDIO_START,
  SocketEventType.CHANNEL_USER_AUDIO_STOP,
  SocketEventType.CHANNEL_USER_WEBCAM_START,
  SocketEventType.CHANNEL_USER_WEBCAM_STOP,
  SocketEventType.CHANNEL_USER_SCREEN_START,
  SocketEventType.CHANNEL_USER_SCREEN_STOP,
];

/**
 * Who is in which call, everywhere this account can see: what the voice rows
 * and the server switcher show. The call this device is in has its own,
 * faster picture from LiveKit (CallContext); this is everyone else's.
 */
export function LivePresenceProvider({ children }: { children: React.ReactNode }) {
  const { user } = useSession();
  const { socket } = useSocket();
  const [live, setLive] = useState<LiveChannels>({});

  const merge = useCallback((channels: IChannelLive[] | undefined) => {
    if (!Array.isArray(channels) || channels.length === 0) return;
    setLive((previous) => {
      const next = { ...previous };
      for (const channel of channels) if (channel?.channelId) next[channel.channelId] = channel;
      return next;
    });
  }, []);

  const refreshLive = useCallback(async () => {
    const [servers, direct] = await Promise.allSettled([api.live.getServersLiveData(), api.live.getPrivateLiveData()]);
    // a fresh read replaces what was known, so calls that ended while away go
    setLive({});
    if (servers.status === "fulfilled") merge(servers.value.channels);
    if (direct.status === "fulfilled") merge(direct.value.channels);
  }, [merge]);

  useEffect(() => {
    setLive({});
    if (user) void refreshLive();
  }, [user?.id, refreshLive]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let reconnecting = false;
    const sync = (channelId: unknown, channelLive: unknown, leftUserId?: number) => {
      const id = Number(channelId);
      if (!id) return;
      setLive((previous) => applyLiveUpdate(previous, id, channelLive as Partial<IChannelLive> | null, leftUserId));
    };

    const unsubscribe = [
      socket.on("connect", () => {
        if (reconnecting) void refreshLive();
        reconnecting = true;
      }),
      socket.on(SocketEventType.CHANNEL_ROOM_STARTED, (data: { channelId?: number }) => {
        const channelId = Number(data?.channelId);
        if (channelId) setLive((previous) => applyRoomStarted(previous, channelId));
      }),
      socket.on(SocketEventType.CHANNEL_ROOM_FINISHED, (data: { channelId?: number }) => {
        const channelId = Number(data?.channelId);
        if (!channelId) return;
        setLive((previous) => {
          const { [channelId]: _finished, ...rest } = previous;
          return rest;
        });
      }),
      socket.on(
        SocketEventType.CHANNEL_PARTICIPANT_LEFT,
        (data: { channelId?: number; channelLive?: unknown; userId?: number }) =>
          sync(data?.channelId, data?.channelLive, data?.userId),
      ),
      ...LIVE_EVENTS.map((event) =>
        socket.on(event, (data: { channelId?: number; channelLive?: unknown }) =>
          sync(data?.channelId, data?.channelLive),
        ),
      ),
    ];
    return () => unsubscribe.forEach((off) => off());
  }, [socket, refreshLive]);

  const liveUsers = useCallback((channelId: number) => live[channelId]?.users ?? EMPTY, [live]);
  const serverLiveUsers = useCallback(
    (serverId: number, knownChannelIds: number[] = []) => serverVoiceUsers(live, serverId, knownChannelIds),
    [live],
  );

  const value = useMemo(
    () => ({ live, liveUsers, serverLiveUsers, refreshLive }),
    [live, liveUsers, serverLiveUsers, refreshLive],
  );
  return <LivePresenceContext.Provider value={value}>{children}</LivePresenceContext.Provider>;
}

export function useLivePresence(): LivePresenceValue {
  const context = useContext(LivePresenceContext);
  if (!context) throw new Error("useLivePresence must be used within LivePresenceProvider");
  return context;
}
