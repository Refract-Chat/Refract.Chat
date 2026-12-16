import { Gamepad2, Loader2 } from "lucide-react";
import type { IActivitySession } from "@refract-chat/sdk";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useJoinActivity } from "../../hooks/useJoinActivity";
import { useLivekit } from "../../contexts/LivekitContext";

/** The active activity, directly beneath its voice channel's name. */
export function ChannelActivityEntry({ session }: { session: IActivitySession }) {
  const user = useCurrentUser();
  const { isConnected, connectedChannelId } = useLivekit();
  const { join, busy } = useJoinActivity();
  const inCall = isConnected && connectedChannelId === session.channelId;
  const joined = !!user && session.participantIds.includes(user.id);
  const action = inCall ? (joined ? "Open activity" : "Click to join") : "View activity";
  return (
    <button
      type="button"
      onClick={() => void join(session)}
      disabled={busy}
      aria-label={`${action}: ${session.activity.name}`}
      className="mx-2 my-1 flex w-[calc(100%-1rem)] items-center gap-2 rounded-md border border-primary/25 bg-primary/10 px-2 py-1.5 text-left text-primary hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60">
      {busy ? (
        <Loader2 size={15} className="shrink-0 animate-spin" aria-hidden />
      ) : (
        <Gamepad2 size={15} className="shrink-0" aria-hidden />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-semibold">{session.activity.name}</span>
        <span className="block text-[11px] opacity-80">{busy ? "Joining…" : action}</span>
      </span>
      <span className="text-xs tabular-nums" title={`${session.participantIds.length} playing`}>
        {session.participantIds.length}
      </span>
    </button>
  );
}
