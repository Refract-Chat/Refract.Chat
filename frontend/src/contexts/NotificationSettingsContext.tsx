import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  DEFAULT_CHANNEL_NOTIFICATION_SETTING,
  DEFAULT_SERVER_NOTIFICATION_SETTING,
  IChannelNotificationSetting,
  IChannelNotificationUpdate,
  IServerNotificationSetting,
  IServerNotificationUpdate,
  SocketEventType,
  isChannelMuted as channelMutedBy,
  isMuteActive,
} from "@refract-chat/sdk";

import { useAuth } from "./AuthContext";
import { useSocket } from "./SocketContext";
import { expiryTimerDelay } from "../lib/expiryTimer";

/** the latest settings, for socket handlers that must not re-subscribe on every change */
export interface INotificationSettingsSnapshot {
  servers: Record<number, IServerNotificationSetting>;
  channels: Record<number, IChannelNotificationSetting>;
}

interface INotificationSettingsContext extends INotificationSettingsSnapshot {
  /** false until this user's settings have arrived; nothing should be muted by guesswork before then */
  isLoaded: boolean;
  getServerSetting: (serverId: number) => IServerNotificationSetting;
  getChannelSetting: (channelId: number, serverId: number) => IChannelNotificationSetting;
  isServerMuted: (serverId: number) => boolean;
  /** muted itself, or through its server */
  isChannelMuted: (channelId: number, serverId: number | null | undefined) => boolean;
  updateServerSetting: (serverId: number, changes: IServerNotificationUpdate) => Promise<void>;
  updateChannelSetting: (channelId: number, changes: IChannelNotificationUpdate) => Promise<void>;
  snapshotRef: React.MutableRefObject<INotificationSettingsSnapshot>;
  /**
   * Bumped whenever settings change, or a timed mute runs out. Unread badges
   * rolled up on the server depend on mutes, so a change means re-reading them.
   */
  version: number;
}

const EMPTY: INotificationSettingsSnapshot = { servers: {}, channels: {} };

const NotificationSettingsContext = createContext<INotificationSettingsContext | undefined>(undefined);

const isDefaultServer = (setting: IServerNotificationSetting) =>
  !setting.muted && setting.level === "all" && !setting.suppressEveryone && !setting.suppressRoles;

const isDefaultChannel = (setting: IChannelNotificationSetting) => !setting.muted && setting.level === null;

/**
 * This user's notification settings for servers and their channels: mutes,
 * what notifies, and which mentions count.
 *
 * It sits outside DataBootstrap, whose UnreadBridge hands it to
 * lib/stores/unreadStore for notifications and the open server's badge totals;
 * the server applies the same rules to everything else it counts.
 */
export function NotificationSettingsProvider({ children }: { children: React.ReactNode }) {
  const { user, token } = useAuth();
  const { socket } = useSocket();

  const [settings, setSettingsState] = useState<INotificationSettingsSnapshot>(EMPTY);
  const [isLoaded, setIsLoaded] = useState(false);
  const [version, setVersion] = useState(0);
  const snapshotRef = useRef<INotificationSettingsSnapshot>(EMPTY);

  // written through so a socket handler running before the next render sees it
  const setSettings = useCallback((update: (prev: INotificationSettingsSnapshot) => INotificationSettingsSnapshot) => {
    const next = update(snapshotRef.current);
    snapshotRef.current = next;
    setSettingsState(next);
    setVersion((value) => value + 1);
  }, []);

  const applyServer = useCallback(
    (setting: IServerNotificationSetting) =>
      setSettings((prev) => {
        const servers = { ...prev.servers };
        if (isDefaultServer(setting)) delete servers[setting.serverId];
        else servers[setting.serverId] = setting;
        return { ...prev, servers };
      }),
    [setSettings],
  );

  const applyChannel = useCallback(
    (setting: IChannelNotificationSetting) =>
      setSettings((prev) => {
        const channels = { ...prev.channels };
        if (isDefaultChannel(setting)) delete channels[setting.channelId];
        else channels[setting.channelId] = setting;
        return { ...prev, channels };
      }),
    [setSettings],
  );

  useEffect(() => {
    setSettings(() => EMPTY);
    setIsLoaded(false);
    if (!token || !user?.id) return;

    let cancelled = false;
    api.notifications
      .getSettings()
      .then((res) => {
        if (cancelled) return;
        setSettings(() => ({
          servers: Object.fromEntries(res.servers.map((setting) => [setting.serverId, setting])),
          channels: Object.fromEntries(res.channels.map((setting) => [setting.channelId, setting])),
        }));
        setIsLoaded(true);
      })
      .catch((error) => {
        // without them everything notifies, which is what a new account gets anyway
        console.debug("failed to load notification settings:", error);
        if (!cancelled) setIsLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [token, user?.id, setSettings]);

  // another device of this user changed one
  useEffect(() => {
    if (!token) return;
    return socket.on(SocketEventType.NOTIFICATION_SETTING_UPDATED, (data: any) => {
      if (data?.server && typeof data.server.serverId === "number") applyServer(data.server);
      if (data?.channel && typeof data.channel.channelId === "number") applyChannel(data.channel);
    });
  }, [socket, token, applyServer, applyChannel]);

  // a server that is gone takes its settings with it
  useEffect(() => {
    if (!token) return;
    return socket.on(SocketEventType.SERVER_DELETED, (data: any) => {
      const serverId = Number(data?.serverId);
      if (!serverId) return;
      setSettings((prev) => ({
        servers: Object.fromEntries(Object.entries(prev.servers).filter(([id]) => Number(id) !== serverId)),
        channels: Object.fromEntries(
          Object.entries(prev.channels).filter(([, setting]) => setting.serverId !== serverId),
        ),
      }));
    });
  }, [socket, token, setSettings]);

  // A timed mute ends with no event to say so. Wake when the soonest one does,
  // so the badges and dimming it held back come back without a reload.
  useEffect(() => {
    const now = Date.now();
    let soonest = Infinity;
    for (const setting of [...Object.values(settings.servers), ...Object.values(settings.channels)]) {
      const end = setting.muted && setting.mutedUntil ? Date.parse(setting.mutedUntil) : NaN;
      if (end > now && end < soonest) soonest = end;
    }
    const delay = expiryTimerDelay(soonest, now);
    if (delay === null) return;
    const timer = setTimeout(() => setVersion((value) => value + 1), delay);
    return () => clearTimeout(timer);
  }, [settings, version]);

  const getServerSetting = useCallback(
    (serverId: number): IServerNotificationSetting =>
      settings.servers[serverId] ?? { serverId, ...DEFAULT_SERVER_NOTIFICATION_SETTING },
    [settings],
  );

  const getChannelSetting = useCallback(
    (channelId: number, serverId: number): IChannelNotificationSetting =>
      settings.channels[channelId] ?? { channelId, serverId, ...DEFAULT_CHANNEL_NOTIFICATION_SETTING },
    [settings],
  );

  const isServerMuted = useCallback(
    (serverId: number) => isMuteActive(settings.servers[serverId]),
    // version is what makes a mute that has run out read as off
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings, version],
  );

  const isChannelMuted = useCallback(
    (channelId: number, serverId: number | null | undefined) =>
      channelMutedBy(serverId ? settings.servers[serverId] : undefined, settings.channels[channelId]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings, version],
  );

  const updateServerSetting = useCallback(
    async (serverId: number, changes: IServerNotificationUpdate) => {
      const res = await api.notifications.updateServerSetting(serverId, changes);
      applyServer(res.setting);
    },
    [applyServer],
  );

  const updateChannelSetting = useCallback(
    async (channelId: number, changes: IChannelNotificationUpdate) => {
      const res = await api.notifications.updateChannelSetting(channelId, changes);
      applyChannel(res.setting);
    },
    [applyChannel],
  );

  const value = useMemo<INotificationSettingsContext>(
    () => ({
      ...settings,
      isLoaded,
      getServerSetting,
      getChannelSetting,
      isServerMuted,
      isChannelMuted,
      updateServerSetting,
      updateChannelSetting,
      snapshotRef,
      version,
    }),
    [
      settings,
      isLoaded,
      getServerSetting,
      getChannelSetting,
      isServerMuted,
      isChannelMuted,
      updateServerSetting,
      updateChannelSetting,
      version,
    ],
  );

  return <NotificationSettingsContext.Provider value={value}>{children}</NotificationSettingsContext.Provider>;
}

export function useNotificationSettings() {
  const context = useContext(NotificationSettingsContext);
  if (!context) throw new Error("useNotificationSettings must be used within a NotificationSettingsProvider");
  return context;
}
