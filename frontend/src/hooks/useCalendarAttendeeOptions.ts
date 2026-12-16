import { useCallback, useEffect, useState } from "react";
import { api, SocketEventType, toApiErrorResponse, type IUserFull } from "@refract-chat/sdk";
import { useSocket } from "../contexts/SocketContext";

const NO_MEMBERS: IUserFull[] = [];

/** A form lookup must resolve the selected channel before offering or saving attendees. */
export function useCalendarAttendeeOptions(serverId: number, channelId: number | null) {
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
      const request = ++sequence;
      setState({ channelId, members: NO_MEMBERS, loading: true, error: null });
      try {
        const { members } = await api.channel.getChannelMembers(channelId);
        if (!active || request !== sequence) return;
        setState({ channelId, members: members.filter((member) => !member.isBot), loading: false, error: null });
      } catch (cause) {
        if (!active || request !== sequence) return;
        setState({
          channelId,
          members: NO_MEMBERS,
          loading: false,
          error: toApiErrorResponse(cause).message || "Could not load people with access to this channel.",
        });
      }
    };
    const refresh = (change?: { serverId?: number; channelId?: number }) => {
      if (change?.serverId && change.serverId !== serverId) return;
      if (change?.channelId && change.channelId !== channelId) return;
      void load();
    };
    void load();
    const off = [
      socket.on("connect", () => void load()),
      // this user's access, or who holds which role, decides who can see the channel
      socket.on(SocketEventType.USER_PERMISSIONS_CHANGED, refresh),
      socket.on(SocketEventType.SERVER_MEMBER_ROLES_UPDATED, refresh),
      socket.on(SocketEventType.SERVER_CHANNELS_UPDATED, refresh),
      socket.on(SocketEventType.SERVER_MEMBER_JOINED, refresh),
      socket.on(SocketEventType.SERVER_MEMBER_LEFT, refresh),
    ];
    return () => {
      active = false;
      off.forEach((unsubscribe) => unsubscribe());
    };
  }, [serverId, channelId, retry, socket]);

  const reload = useCallback(() => setRetry((value) => value + 1), []);
  const current = channelId !== null && state.channelId === channelId;
  return {
    members: current ? state.members : NO_MEMBERS,
    loading: channelId !== null && (!current || state.loading),
    error: current ? state.error : null,
    ready: current && !state.loading && !state.error,
    reload,
  };
}
