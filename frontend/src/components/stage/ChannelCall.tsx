import { lazy, Suspense, type ReactNode } from "react";
import { Lock, RefreshCw, Users, Volume2, WifiOff } from "lucide-react";

import { useLivekit } from "../../contexts/LivekitContext";
import { cn } from "../ui/utils";
import { usePermissions } from "../../hooks/usePermissions";
import { OrbitSkeleton } from "./OrbitSkeleton";
// not left to CallStage: the first join's skeleton shows before that has loaded
import "./stage.css";

// loaded with the first call: it brings livekit's components with it
const CallStage = lazy(() => import("./CallStage").then((module) => ({ default: module.CallStage })));

interface ChannelCallProps {
  channelId: number;
  channelName: string;
  /** the call kept small above a conversation */
  compact?: boolean;
  /** channel header slot for the stage's layout actions */
  headerActions?: HTMLElement | null;
}

/** refusals that trying again cannot fix */
const ACCESS_ERROR_CODES = new Set(["insufficient_permissions", "unauthorized", "channel_not_found"]);

/**
 * A channel's call, whatever kind of channel: joining it, why it can't be
 * joined, and once in, its stage. A voice channel shows it in place of
 * messages; a conversation above them.
 */
export function ChannelCall({ channelId, channelName, compact = false, headerActions }: ChannelCallProps) {
  const { isLoading, error, errorCode, errorChannelId, isConnected, connectedChannelId, joinRTC } = useLivekit();
  const { hasChannelPermission } = usePermissions();

  const isConnectedHere = isConnected && connectedChannelId === channelId;
  // the token request finishing is not the same as the room being connected.
  // without this the "not connected" panel flashes up for the length of the
  // webrtc handshake, between the spinner and the call
  const isJoiningHere = !isConnected && connectedChannelId === channelId;
  // an error from joining some other channel is not this channel's problem
  const errorHere = error && (errorChannelId === null || errorChannelId === channelId) ? error : null;
  // Known up front from the member's roles: say so rather than try to join and
  // fail. A refusal from the server - roles changed since the list loaded -
  // lands in the same place.
  const cannotConnect =
    (!isConnectedHere && !hasChannelPermission("connect", channelId)) ||
    (!!errorHere && errorCode !== null && ACCESS_ERROR_CODES.has(errorCode));
  const join = () => void joinRTC(channelId);
  const tryAgain = { label: "Try again", icon: <RefreshCw size={14} aria-hidden />, onClick: join };

  let content: ReactNode;
  if (cannotConnect) {
    const gone = errorCode === "channel_not_found";
    content = (
      <CallNotice
        icon={<Lock size={34} />}
        title={gone ? "This channel is no longer available" : "You can't join this call"}
        body={
          gone
            ? "It may have been deleted, or made private."
            : `Your roles don't include permission to connect to ${channelName}. If you think they should, ask a server admin.`
        }
      />
    );
  } else if (isLoading || (isJoiningHere && !errorHere)) {
    content = <OrbitSkeleton />;
  } else if (errorHere && errorCode === "channel_full") {
    // at its user limit: someone leaving is the fix, so trying again is offered
    content = (
      <CallNotice
        icon={<Users size={34} />}
        title={`${channelName} is full`}
        body={`${errorHere} Try again when someone leaves.`}
        action={tryAgain}
      />
    );
  } else if (errorHere) {
    content = (
      <CallNotice icon={<WifiOff size={32} />} title="Couldn't connect" body={errorHere} action={tryAgain} alert />
    );
  } else if (!isConnectedHere) {
    content = (
      <CallNotice
        icon={<Volume2 size={36} />}
        title="Not connected"
        body={`Click ${channelName} in the sidebar to rejoin.`}
        action={{ label: "Pull up a seat", onClick: join }}
      />
    );
  } else {
    content = (
      <Suspense fallback={<OrbitSkeleton />}>
        <CallStage channelName={channelName} compact={compact} headerActions={headerActions} />
      </Suspense>
    );
  }

  return (
    <section className="call-stage" aria-label={`${channelName} call`}>
      {content}
    </section>
  );
}

/** why there is no call to show yet, and what to do about it */
function CallNotice({
  icon,
  title,
  body,
  action,
  alert = false,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  action?: { label: string; icon?: ReactNode; onClick: () => void };
  alert?: boolean;
}) {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="max-w-sm text-center" role={alert ? "alert" : "status"}>
        <div
          className={cn(
            "mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-full border",
            alert ? "border-red-500/30 bg-red-500/15 text-red-400" : "border-white/10 bg-white/5 text-white/40",
          )}>
          {icon}
        </div>
        <p className={cn("text-lg font-semibold", alert ? "text-red-400" : "text-white/85")}>{title}</p>
        <p className="mt-2 text-sm leading-relaxed text-white/55">{body}</p>
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-white/10 px-6 py-2 text-sm font-medium text-white transition-colors hover:bg-white/20">
            {action.icon}
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}
