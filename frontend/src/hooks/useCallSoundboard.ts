import { useEffect, useState } from "react";
import type { ChannelPermission, IChannel } from "@refract-chat/sdk";

import { callSoundboard, type CallSoundboard } from "../lib/callBar";

/**
 * The soundboard of the call this user is in (lib/callBar), for the call bar's
 * button and for local control. It is remembered for as long as the call is in
 * that channel: the call's server stays known while another server is browsed,
 * and while the channel is missing from the lists for a moment.
 *
 * The channel and the permission check are handed in, so this reads no data of
 * its own and both callers answer from the same thing.
 */
export function useCallSoundboard(
  connectedChannelId: number | null,
  channel: IChannel | undefined,
  hasChannelPermission: (permission: ChannelPermission, channelId: number) => boolean,
): CallSoundboard | null {
  const current = callSoundboard(channel, hasChannelPermission);
  const [held, setHeld] = useState<CallSoundboard | null>(null);
  useEffect(() => {
    if (current) setHeld(current);
  }, [current?.channelId, current?.serverId, current?.allowed]); // eslint-disable-line react-hooks/exhaustive-deps
  return held?.channelId === connectedChannelId ? held : null;
}
