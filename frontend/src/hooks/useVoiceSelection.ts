import { useEffect, useRef } from "react";

/** React to navigation, not to a moderator move or a room connection update. */
export function useVoiceSelection(
  channelId: number | null,
  isVoice: boolean,
  connectedChannelId: number | null,
  userLeftChannelId: number | null,
  join: (channelId: number) => Promise<void>,
) {
  const selection = useRef<number | null>(null);
  useEffect(() => {
    const next = isVoice ? channelId : null;
    if (selection.current === next) return;
    selection.current = next;
    if (next !== null && connectedChannelId !== next && userLeftChannelId !== next) void join(next);
  }, [channelId, isVoice, connectedChannelId, userLeftChannelId, join]);
}
