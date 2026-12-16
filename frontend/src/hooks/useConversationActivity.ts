import { useEffect, useMemo, useState } from "react";
import { SocketEventType } from "@refract-chat/sdk";

import { useSocket } from "../contexts/SocketContext";
import { useConversations } from "./useConversations";

/**
 * When each direct message was last talked in, in epoch ms, for putting the
 * most recent first. Starts from what the conversation list said and moves
 * on as messages arrive.
 */
export function useConversationActivity(): Record<number, number> {
  const privateChannels = useConversations();
  const { socket } = useSocket();
  const [live, setLive] = useState<Record<number, number>>({});

  useEffect(
    () =>
      socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, (data: any) => {
        const message = data?.message;
        const channelId = Number(message?.channelId);
        if (!channelId || message?.serverId) return;
        const at = typeof message.createdAt === "number" ? message.createdAt : Date.parse(message.createdAt);
        if (!Number.isFinite(at)) return;
        setLive((previous) => (previous[channelId] >= at ? previous : { ...previous, [channelId]: at }));
      }),
    [socket],
  );

  return useMemo(() => {
    const activity: Record<number, number> = {};
    for (const channel of privateChannels) {
      const listed = channel.lastMessageAt ? Date.parse(channel.lastMessageAt) : NaN;
      const latest = Math.max(Number.isFinite(listed) ? listed : 0, live[channel.id] ?? 0);
      if (latest > 0) activity[channel.id] = latest;
    }
    return activity;
  }, [privateChannels, live]);
}
