import { useCallback, useEffect, useRef, useState } from "react";

import {
  api,
  SocketEventType,
  toApiErrorResponse,
  type ICalendarEvent,
  type ICalendarUpdatedEvent,
  type IUserFull,
} from "@refract-chat/sdk";

import { useSocket } from "../contexts/SocketContext";

const NO_EVENTS: ICalendarEvent[] = [];
const NO_IDS: number[] = [];
const NO_MEMBERS: IUserFull[] = [];

/**
 * A server's events between two times, kept current: read again when anyone
 * changes an event, when a member leaves (their attendance goes with them),
 * and after the connection comes back.
 */
export function useCalendarEvents(serverId: number, enabled: boolean, from: Date, to: Date) {
  const { socket } = useSocket();
  const fromTime = from.getTime();
  const toTime = to.getTime();
  const key = `${serverId}:${fromTime}:${toTime}`;
  const [state, setState] = useState<{ key: string; events: ICalendarEvent[]; loading: boolean; error: string | null }>(
    {
      key: "",
      events: NO_EVENTS,
      loading: true,
      error: null,
    },
  );
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((count) => count + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    api.calendar.list(serverId, { from: new Date(fromTime).toISOString(), to: new Date(toTime).toISOString() }).then(
      (result) => {
        if (current) setState({ key, events: result.events, loading: false, error: null });
      },
      (cause) => {
        if (!current) return;
        setState((previous) => ({
          key,
          // what was shown stays on screen through a failed refresh of the same stretch
          events: previous.key === key ? previous.events : NO_EVENTS,
          loading: false,
          error: toApiErrorResponse(cause).message || "Couldn't load events.",
        }));
      },
    );
    return () => {
      current = false;
    };
  }, [enabled, serverId, fromTime, toTime, key, revision]);

  useEffect(() => {
    if (!enabled) return;
    const forThisServer = (event?: { serverId?: number }) => {
      if (event?.serverId === serverId) reload();
    };
    const off = [
      socket.on("connect", reload),
      socket.on(SocketEventType.CALENDAR_UPDATED, forThisServer as (event: ICalendarUpdatedEvent) => void),
      socket.on(SocketEventType.SERVER_MEMBER_LEFT, forThisServer),
    ];
    return () => off.forEach((unsubscribe) => unsubscribe());
  }, [enabled, serverId, socket, reload]);

  const loaded = state.key === key;
  return {
    events: loaded ? state.events : NO_EVENTS,
    /** false until this stretch has been read at least once */
    loaded,
    loading: state.loading,
    error: state.error,
    reload,
  };
}

/**
 * The events a member has not opened yet, for the count beside Events and the
 * "New" mark on each. An event stops being new once its details are shown.
 */
export function useCalendarUnread(serverId: number | null, enabled: boolean) {
  const { socket } = useSocket();
  const [state, setState] = useState<{ serverId: number | null; eventIds: number[] }>({
    serverId: null,
    eventIds: NO_IDS,
  });
  // answers arrive out of order: only the latest request may set the count
  const request = useRef(0);

  const reload = useCallback(() => {
    if (!enabled || serverId === null) return;
    const version = ++request.current;
    api.calendar.unread(serverId).then(
      (result) => {
        if (version === request.current) setState({ serverId, eventIds: result.eventIds });
      },
      // a count that could not be read is left as it was, not made up
      () => undefined,
    );
  }, [enabled, serverId]);

  useEffect(() => {
    request.current++;
    if (!enabled || serverId === null) return;
    reload();
    const forThisServer = (event?: { serverId?: number }) => {
      if (event?.serverId === serverId) reload();
    };
    const off = [
      socket.on("connect", reload),
      socket.on(SocketEventType.CALENDAR_UPDATED, forThisServer as (event: ICalendarUpdatedEvent) => void),
      // read on another device, or just now on this one
      socket.on(SocketEventType.CALENDAR_READ_UPDATED, forThisServer),
    ];
    return () => off.forEach((unsubscribe) => unsubscribe());
  }, [enabled, serverId, socket, reload]);

  const markSeen = useCallback(
    async (eventId: number) => {
      if (serverId === null) return;
      const version = ++request.current;
      const result = await api.calendar.markSeen(serverId, eventId);
      if (version === request.current) setState({ serverId, eventIds: result.eventIds });
    },
    [serverId],
  );

  const eventIds = enabled && state.serverId === serverId ? state.eventIds : NO_IDS;
  return { count: eventIds.length, eventIds, reload, markSeen };
}

/**
 * Who can be tagged on an event linked to a channel: the people who can see
 * that channel, without bots. The form waits for this before it offers or
 * saves attendees, as the server checks the same thing again.
 */
export function useCalendarAttendeeOptions(channelId: number | null) {
  const { socket } = useSocket();
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{
    channelId: number | null;
    members: IUserFull[];
    loading: boolean;
    error: string | null;
  }>({ channelId: null, members: NO_MEMBERS, loading: false, error: null });

  useEffect(() => {
    if (channelId === null) return;
    let active = true;
    let sequence = 0;
    const load = async () => {
      const current = ++sequence;
      setState({ channelId, members: NO_MEMBERS, loading: true, error: null });
      try {
        const { members } = await api.channel.getChannelMembers(channelId);
        if (!active || current !== sequence) return;
        setState({ channelId, members: members.filter((member) => !member.isBot), loading: false, error: null });
      } catch (cause) {
        if (!active || current !== sequence) return;
        setState({
          channelId,
          members: NO_MEMBERS,
          loading: false,
          error: toApiErrorResponse(cause).message || "Couldn't load the people with access to this channel.",
        });
      }
    };
    void load();
    const off = socket.on("connect", () => void load());
    return () => {
      active = false;
      off();
    };
  }, [channelId, retry, socket]);

  const reload = useCallback(() => setRetry((count) => count + 1), []);
  const current = channelId !== null && state.channelId === channelId;
  return {
    members: current ? state.members : NO_MEMBERS,
    loading: channelId !== null && (!current || state.loading),
    error: current ? state.error : null,
    ready: current && !state.loading && !state.error,
    reload,
  };
}
