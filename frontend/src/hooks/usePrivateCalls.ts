import { useMemo } from "react";

import { useLiveChannels } from "./useLiveChannels";
import { useConversations } from "./useConversations";

/**
 * Who is talking in your private conversations, from the same live data the
 * voice channels use. Only conversations you are in are ever reported, so a
 * friend's call with someone else never shows.
 */
export function usePrivateCalls() {
  const privateChannels = useConversations();
  const liveChannels = useLiveChannels();

  return useMemo(() => {
    const channelIds = new Set<number>();
    const userIds = new Set<number>();

    for (const channel of privateChannels) {
      const users: Array<{ id: number }> = liveChannels[channel.id]?.users ?? [];
      if (users.length === 0) continue;
      channelIds.add(channel.id);
      users.forEach((user) => userIds.add(Number(user.id)));
    }

    return {
      /** whether this conversation has a call going */
      isChannelInCall: (channelId: number) => channelIds.has(channelId),
      /** whether this person is in a call in one of your conversations */
      isUserInCall: (userId: number) => userIds.has(userId),
    };
  }, [privateChannels, liveChannels]);
}
