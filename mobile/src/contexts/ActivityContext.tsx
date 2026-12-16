import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { api, SocketEventType, type ActivitySessionUpdatedEvent, type IActivitySession } from "@refract-chat/sdk";

import { areNotificationsSuppressed } from "../lib/pushNotifications";
import { navigationRef } from "../navigation/ref";
import { useCall } from "./CallContext";
import { useData } from "./DataContext";
import { usePreferences } from "./PreferencesContext";
import { useSession } from "./SessionContext";
import { useSocket } from "./SocketContext";
import { useToast } from "./ToastContext";

type Sessions = Record<number, IActivitySession | null | undefined>;
const ActivityContext = createContext<{ sessions: Sessions; load: (channelId: number) => void } | null>(null);

/** Activity awareness on phones; participation still uses the web or desktop activity host. */
export function ActivityProvider({ children }: { children: React.ReactNode }) {
  const { user, instanceUrl } = useSession();
  const { socket } = useSocket();
  const call = useCall();
  const { displayName, findChannel } = useData();
  const { preferences } = usePreferences();
  const { show, dismiss } = useToast();
  const [sessions, setSessions] = useState<Sessions>({});
  const known = useRef<Sessions>({});
  const requests = useRef(new Map<number, object>());
  const observed = useRef(new Set<number>());
  const callChannel = useRef(call.channelId);
  callChannel.current = call.channelId;
  const latest = useRef({ user, preferences, displayName, findChannel, callStatus: call.status });
  latest.current = { user, preferences, displayName, findChannel, callStatus: call.status };

  const load = useCallback((channelId: number) => {
    observed.current.add(channelId);
    if (requests.current.has(channelId)) return;
    const request = {};
    requests.current.set(channelId, request);
    void api.activity
      .getSession(channelId)
      .then(({ session }) => {
        if (requests.current.get(channelId) !== request) return;
        known.current = { ...known.current, [channelId]: session };
        setSessions(known.current);
      })
      .catch(() => undefined)
      .finally(() => {
        if (requests.current.get(channelId) === request) requests.current.delete(channelId);
      });
  }, []);

  useEffect(() => {
    known.current = {};
    requests.current.clear();
    setSessions({});
    if (!user) return;
    const refresh = () => {
      requests.current.clear();
      for (const channelId of observed.current) load(channelId);
    };
    const unsubscribe = [
      socket.on("connect", refresh),
      socket.on(SocketEventType.ACTIVITY_SESSION_UPDATED, ({ channelId, session }: ActivitySessionUpdatedEvent) => {
        const previous = known.current[channelId];
        // A socket update wins over a slower initial GET.
        requests.current.delete(channelId);
        known.current = { ...known.current, [channelId]: session };
        setSessions(known.current);
        if (previous && previous.id !== session?.id) dismiss(`activity:${previous.id}`);
        const state = latest.current;
        if (
          !session ||
          previous === undefined ||
          session.id === previous?.id ||
          session.startedBy === state.user?.id ||
          callChannel.current !== channelId ||
          state.callStatus !== "connected" ||
          state.preferences.enableToastNotifications === false ||
          state.user?.activeStatus === "dnd" ||
          areNotificationsSuppressed() ||
          AppState.currentState !== "active"
        )
          return;
        const channel = state.findChannel(channelId);
        show({
          id: `activity:${session.id}`,
          title: `${session.activity.name} started`,
          description: `${state.displayName(session.startedBy, channel?.serverId ?? null)} started an activity in ${channel?.name || "your call"}. Open Refract on desktop or web to join.`,
          icon: "sparkles",
          actionLabel: "View voice channel",
          onPress: () => {
            if (navigationRef.isReady())
              navigationRef.navigate("VoiceStage", { channelId, serverId: channel?.serverId });
          },
        });
      }),
      socket.on(SocketEventType.CHANNEL_ROOM_FINISHED, ({ channelId }: { channelId?: number }) => {
        if (channelId === undefined) return;
        const previous = known.current[channelId];
        requests.current.delete(channelId);
        known.current = { ...known.current, [channelId]: null };
        setSessions(known.current);
        if (previous) dismiss(`activity:${previous.id}`);
      }),
    ];
    refresh();
    return () => {
      unsubscribe.forEach((off) => off());
      requests.current.clear();
      observed.current.clear();
    };
  }, [socket, user?.id, instanceUrl, load, show, dismiss]);

  useEffect(() => {
    if (call.channelId !== null && user) load(call.channelId);
    return () => {
      const previous = call.channelId === null ? null : known.current[call.channelId];
      if (previous) dismiss(`activity:${previous.id}`);
    };
  }, [call.channelId, user?.id, load, dismiss]);

  const value = useMemo(() => ({ sessions, load }), [sessions, load]);
  return <ActivityContext.Provider value={value}>{children}</ActivityContext.Provider>;
}

export function useActivitySession(channelId: number) {
  const context = useContext(ActivityContext);
  if (!context) throw new Error("useActivitySession must be used within ActivityProvider");
  const { sessions, load } = context;
  useEffect(() => load(channelId), [channelId, load]);
  return sessions[channelId] ?? null;
}
