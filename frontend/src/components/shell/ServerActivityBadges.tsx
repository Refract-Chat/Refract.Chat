import type { ReactNode } from "react";
import { Headphones, MonitorUp } from "lucide-react";
import { useLivekit } from "../../contexts/LivekitContext";
import { cn } from "../ui/utils";
import { useShell } from "./ShellContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useLiveChannels } from "../../hooks/useLiveChannels";
import { useChannelLookup } from "../../hooks/useChannels";

/** Other people in a server's voice channels, including servers not opened yet. */
export function useOtherVoiceActivity(): (serverId: number) => boolean {
  const currentUser = useCurrentUser();
  const liveChannels = useLiveChannels();
  const channelById = useChannelLookup();
  const occupied = new Set<number>();
  for (const [channelId, live] of Object.entries(liveChannels)) {
    const serverId = live?.serverId ?? channelById(Number(channelId))?.serverId;
    if (serverId != null && live?.users?.some((user) => user.id !== currentUser?.id)) occupied.add(serverId);
  }
  return (serverId) => occupied.has(serverId);
}

export interface ServerActivity {
  inVoice: boolean;
  streaming: boolean;
}

/** What this user is doing in a server's call, for any server: in voice there, and whether they're sharing their screen. */
export function useServerActivityLookup(): (serverId: number) => ServerActivity {
  const { voiceServerId } = useShell();
  const { isConnected, isScreenSharing } = useLivekit();
  return (serverId) => {
    const inVoice = isConnected && voiceServerId === serverId;
    return { inVoice, streaming: inVoice && isScreenSharing };
  };
}

/** Words for a server's title or label, e.g. "in voice · streaming"; empty when nothing is happening. */
export function describeServerActivity({ inVoice, streaming }: ServerActivity) {
  return [inVoice && "in voice", streaming && "streaming"].filter(Boolean).join(" · ");
}

/**
 * A server icon with what the user is doing there badged on its corner: a green
 * headphones dot while in its voice, and a red screen dot beside it while streaming.
 * An `i`, not a span, so the dock's label rules (which target spans) leave it alone.
 */
export function ServerActivityAnchor({
  serverId,
  size = "sm",
  children,
}: {
  serverId: number;
  size?: "sm" | "md";
  children: ReactNode;
}) {
  const { inVoice, streaming } = useServerActivityLookup()(serverId);
  const badge = cn(
    "flex items-center justify-center rounded-full text-white ring-2 ring-background",
    size === "md" ? "size-4" : "size-3",
  );
  const icon = size === "md" ? 10 : 8;
  return (
    <i className="relative inline-flex shrink-0 not-italic">
      {children}
      {inVoice && (
        <i
          className={cn(
            "pointer-events-none absolute flex gap-px",
            size === "md" ? "-bottom-1 -right-1" : "-bottom-1 -right-1.5",
          )}
          data-server-activity={streaming ? "streaming" : "voice"}
          aria-hidden>
          {streaming && (
            <b className={cn(badge, "bg-red-500")} title="Streaming">
              <MonitorUp size={icon} strokeWidth={2.75} />
            </b>
          )}
          <b className={cn(badge, "bg-green-500")} title="In voice">
            <Headphones size={icon} strokeWidth={2.75} />
          </b>
        </i>
      )}
    </i>
  );
}
