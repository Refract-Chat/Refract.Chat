import { useEffect, useRef, useState, type ReactNode } from "react";
import { Gamepad2, Loader2, Play } from "lucide-react";
import { toast } from "sonner";
import { api, displayInstanceDomain, toApiErrorResponse, type IActivity } from "@refract-chat/sdk";

import { useActivitySession } from "../../hooks/useActivitySession";
import { useInstanceConfig } from "../../hooks/useInstanceConfig";
import { useLivekit } from "../../contexts/LivekitContext";
import { activitySessions } from "../../lib/activities";
import { callContentFocus } from "../../lib/callContentFocus";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

/**
 * The activities a call in this channel opens from, to open one in it: the
 * instance's own, or for a voice channel of a server on another instance,
 * that instance's. Opening the one that is already open joins it; another
 * replaces it, which the server only lets whoever started the open one, or
 * someone who may move members, do.
 */
export function ActivityLauncher({
  channelId,
  onStarted,
  trigger,
  align = "start",
}: {
  channelId: number;
  onStarted?: () => void;
  trigger: ReactNode;
  align?: "start" | "center" | "end";
}) {
  const { activitiesSupported } = useInstanceConfig();
  const { connectedChannelId } = useLivekit();
  const currentCall = useRef(connectedChannelId);
  currentCall.current = connectedChannelId;
  useEffect(() => {
    currentCall.current = connectedChannelId;
    return () => {
      currentCall.current = null;
    };
  }, [connectedChannelId]);
  const open = useActivitySession(channelId);
  const [isOpen, setOpen] = useState(false);
  const [activities, setActivities] = useState<IActivity[] | null>(null);
  // the instance whose catalog it is, when the call is another's
  const [hostedBy, setHostedBy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<number | null>(null);

  if (!activitiesSupported) return null;

  const load = () => {
    setError(null);
    api.activity.list(channelId).then(
      ({ activities, instance }) => {
        setActivities(activities);
        setHostedBy(instance ?? null);
      },
      (loadError) => setError(toApiErrorResponse(loadError).message || "Activities could not be loaded."),
    );
  };

  const start = async (activity: IActivity) => {
    setStarting(activity.id);
    try {
      const { session } = await api.activity.start(channelId, activity.id);
      activitySessions.set(channelId, session);
      if (session && currentCall.current === channelId) {
        callContentFocus.request(channelId, { kind: "activity", sessionId: session.id });
        onStarted?.();
      }
      setOpen(false);
    } catch (startError) {
      toast.error(toApiErrorResponse(startError).message || `Could not open ${activity.name}.`);
    } finally {
      setStarting(null);
    }
  };

  return (
    <Popover
      open={isOpen}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) load();
      }}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align={align} side="top" sideOffset={8} className="w-72 p-2" aria-label="Activities">
        <p className="px-2 pb-2 pt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Activities</p>
        {error ? (
          <p role="alert" className="px-2 py-3 text-sm text-destructive">
            {error}
          </p>
        ) : activities === null ? (
          <p role="status" className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
            <Loader2 size={14} className="animate-spin" /> Loading…
          </p>
        ) : activities.length === 0 ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">
            {hostedBy
              ? `No activities on ${displayInstanceDomain(hostedBy)} yet. This call is there, so its activities are what it opens.`
              : "No activities yet. Instance admins add them under Manage instance → Activities."}
          </p>
        ) : (
          <ul className="space-y-1">
            {activities.map((activity) => {
              const isOpenNow = open?.activity.id === activity.id;
              return (
                <li key={activity.id}>
                  <button
                    type="button"
                    disabled={starting !== null}
                    onClick={() => void start(activity)}
                    className="flex w-full items-start gap-3 rounded-md px-2 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:opacity-60">
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-md bg-primary/15 text-primary">
                      {starting === activity.id ? (
                        <Loader2 size={15} className="animate-spin" />
                      ) : isOpenNow ? (
                        <Play size={15} />
                      ) : (
                        <Gamepad2 size={15} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">{activity.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {isOpenNow ? "Open in this call: join it" : activity.description || new URL(activity.url).host}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
