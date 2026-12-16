import { useEffect, useRef } from "react";
import { AppState } from "react-native";

import {
  api,
  resolvePushPreferences,
  SocketEventType,
  type IChannelNotificationSetting,
  type IMessage,
  type IServerNotificationSetting,
  type IUserPeerSetting,
} from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";
import { useSession } from "../contexts/SessionContext";
import { useSocket } from "../contexts/SocketContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { appAudio } from "../lib/appAudio";
import { shouldChimeForMessage } from "../lib/sounds";
import { areNotificationsSuppressed, markForegroundMessageNotice } from "../lib/pushNotifications";

interface NotificationSettings {
  servers: Record<number, IServerNotificationSetting>;
  channels: Record<number, IChannelNotificationSetting>;
}

const NO_SETTINGS: NotificationSettings = { servers: {}, channels: {} };

/**
 * The chime for a new message or a buzz while the app is open, under the same
 * server and channel notification settings and muted people as the web. In the
 * background, notifications are the OS's.
 */
export function useMessageSounds(onMessage?: (message: IMessage, serverId: number | null) => void): void {
  const { user, instanceUrl } = useSession();
  const { socket } = useSocket();
  const { preferences } = usePreferences();
  const { findChannel, isActiveChannel } = useData();
  const userId = user?.id ?? null;

  const latest = useRef({ findChannel, isActiveChannel, preferences, onMessage });
  latest.current = { findChannel, isActiveChannel, preferences, onMessage };
  const settings = useRef(NO_SETTINGS);
  // null until read: like the web, nothing chimes before muted people are known
  const mutedPeers = useRef<Set<number> | null>(null);

  useEffect(() => {
    settings.current = NO_SETTINGS;
    mutedPeers.current = null;
    if (userId === null) return;
    let cancelled = false;

    const load = () => {
      api.notifications.getSettings().then(
        (response) => {
          if (cancelled) return;
          settings.current = {
            servers: Object.fromEntries(response.servers.map((setting) => [setting.serverId, setting])),
            channels: Object.fromEntries(response.channels.map((setting) => [setting.channelId, setting])),
          };
        },
        // without them everything notifies, which is what a new account gets anyway
        (error) => console.warn("failed to load notification settings", error),
      );
      api.peer.getPeerSettings().then(
        (response) => {
          if (cancelled) return;
          const muted = (response.peerSettings ?? []).filter((setting) => setting.isMuted);
          mutedPeers.current = new Set(muted.map((setting) => setting.peerId));
        },
        (error) => console.warn("failed to load peer settings", error),
      );
    };

    const muted = (peerId: number) => mutedPeers.current?.has(peerId) ?? true;
    const appOpen = () => AppState.currentState === "active";

    load();
    const unsubscribe = [
      // anything could have changed while disconnected
      socket.on("connect", load),

      // changed on another device
      socket.on(
        SocketEventType.NOTIFICATION_SETTING_UPDATED,
        (data: { server?: IServerNotificationSetting; channel?: IChannelNotificationSetting }) => {
          const { servers, channels } = settings.current;
          settings.current = {
            servers:
              typeof data?.server?.serverId === "number"
                ? { ...servers, [data.server.serverId]: data.server }
                : servers,
            channels:
              typeof data?.channel?.channelId === "number"
                ? { ...channels, [data.channel.channelId]: data.channel }
                : channels,
          };
        },
      ),
      socket.on(SocketEventType.PEER_SETTING_UPDATED, (data: { peerSetting?: IUserPeerSetting }) => {
        const setting = data?.peerSetting;
        if (!mutedPeers.current || typeof setting?.peerId !== "number") return;
        if (setting.isMuted) mutedPeers.current.add(setting.peerId);
        else mutedPeers.current.delete(setting.peerId);
      }),

      socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, (payload: { message?: IMessage }) => {
        const message = payload?.message;
        if (!message || !appOpen() || !mutedPeers.current || areNotificationsSuppressed()) return;
        const serverId =
          typeof message.serverId === "number"
            ? message.serverId
            : message.serverId === null
              ? null
              : (latest.current.findChannel(message.channelId)?.serverId ?? null);
        const chime = shouldChimeForMessage(message, {
          userId,
          serverId,
          authorMuted: muted(Number(message.createdBy ?? message.author?.id)),
          server: serverId === null ? null : settings.current.servers[serverId],
          channel: settings.current.channels[message.channelId],
          serverMessages: resolvePushPreferences(latest.current.preferences).serverMessages,
          onScreen: latest.current.isActiveChannel(message.channelId),
        });
        if (chime) {
          if (instanceUrl) markForegroundMessageNotice(message.id, { instanceUrl, userId });
          appAudio.play("danger");
          if (latest.current.preferences.enableToastNotifications !== false)
            latest.current.onMessage?.(message, serverId);
        }
      }),

      socket.on(SocketEventType.CHANNEL_BUZZ, (data: { sender?: { id?: number } }) => {
        const senderId = Number(data?.sender?.id);
        if (!senderId || senderId === userId || muted(senderId) || !appOpen() || areNotificationsSuppressed()) return;
        appAudio.play("danger");
      }),
    ];

    return () => {
      cancelled = true;
      unsubscribe.forEach((off) => off());
    };
  }, [socket, userId, instanceUrl]);
}
