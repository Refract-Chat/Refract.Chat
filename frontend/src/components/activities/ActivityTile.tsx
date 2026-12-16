import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DoorOpen, Gamepad2 } from "lucide-react";
import { toast } from "sonner";
import { api, toApiErrorResponse, type ActivityUser, type IActivitySession } from "@refract-chat/sdk";

import { useUserLookup } from "../../hooks/useUsers";
import { useDisplayName } from "../../hooks/useDisplayName";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useLivekit } from "../../contexts/LivekitContext";
import { usePopOut } from "../../hooks/usePopOut";
import { absoluteUrl, activityFrame, activitySessions, activitySlots, type ActivitySlot } from "../../lib/activities";
import { callContentFocus } from "../../lib/callContentFocus";
import { getAssetUrl } from "../../lib/media";
import { ACTIVITY_POP_OUT_SIZE } from "../../lib/popOut";
import { resolvePublicAppUrl } from "../../lib/storage";
import type { TileRect } from "../../lib/videoGrid";
import { FullscreenButton, PopOutButton, PoppedOutCard, StageTile, tileButtonClass } from "../stage/StageTile";
import { UserAvatar } from "../UserAvatar";
import { cn } from "../ui/utils";

interface ActivityTileProps {
  session: IActivitySession;
  joined: boolean;
  /** One pane shows the activity's page when both panes show the same call. */
  presenting?: boolean;
  /** the call's server, for the nicknames the page is told */
  serverId?: number;
  /** where the stage put it; without one it waits out of sight, its page still running */
  rect?: TileRect;
  /** shown large; otherwise a click shows it */
  focused: boolean;
  onShow: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
}

const MAX_FACES = 5;

const list = (names: string[]) =>
  names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;

/** someone in the call, as an activity's page is told about them */
export function useDescribeActivityUser(serverId?: number) {
  const { getUser } = useUserLookup();
  const getDisplayName = useDisplayName();
  return (userId: number): ActivityUser => {
    const user = getUser(userId);
    return {
      id: userId,
      name: getDisplayName(userId, serverId, user?.username ?? "Someone"),
      avatarUrl: absoluteUrl(getAssetUrl(user?.icon ?? null)),
    };
  };
}

/** who has the activity open, as overlapping pictures, with their names on hover */
export function ActivityPeople({ people }: { people: ActivityUser[] }) {
  const faces = people.slice(0, MAX_FACES);
  const more = people.length - faces.length;
  const names = people.map((person) => person.name).join(", ");
  return (
    <ul
      aria-label={`${people.length} in it: ${names}`}
      title={names}
      className="flex shrink-0 items-center -space-x-1.5">
      {faces.map((person) => (
        <li key={person.id}>
          <UserAvatar
            userId={person.id}
            name={person.name}
            size="sm"
            avatarClassName="h-5 w-5 border-2 border-black/60"
            fallbackClassName="text-[8px]"
          />
        </li>
      ))}
      {more > 0 && (
        <li className="relative grid h-5 min-w-5 place-items-center rounded-full border-2 border-black/60 bg-white/15 px-1 text-[9px] font-medium tabular-nums text-white">
          +{more}
        </li>
      )}
    </ul>
  );
}

/**
 * The call's activity on the stage, a tile like a screen share. Someone who
 * has joined it gets its page; anyone else a card offering to join.
 *
 * The page is ActivityHost's, shown in the slot this tile leaves for it, so
 * it keeps running when the stage goes: leaving the call's page turns it
 * into a mini window rather than closing it.
 *
 * Its title bar shares the stage's fullscreen control with streams and
 * cameras. Leaving closes the activity for everyone once the last person has.
 */
export function ActivityTile({
  session,
  joined,
  presenting = true,
  serverId,
  rect,
  focused,
  onShow,
  isFullscreen,
  onToggleFullscreen,
}: ActivityTileProps) {
  const currentUser = useCurrentUser();
  const { connectedChannelId } = useLivekit();
  const currentCall = useRef(connectedChannelId);
  currentCall.current = connectedChannelId;
  useEffect(() => {
    currentCall.current = connectedChannelId;
    return () => {
      currentCall.current = null;
    };
  }, [connectedChannelId]);
  const describe = useDescribeActivityUser(serverId);
  const [busy, setBusy] = useState(false);
  // packaged activities are on the instance's own site; the desktop app reaches it by its server address
  const target = activityFrame(session.activity.url, resolvePublicAppUrl(), session.instance);
  const { name } = session.activity;
  const participants = session.participantIds.map(describe);
  const open = joined && presenting && target && currentUser;
  // in a window of its own (desktop app): ActivityHost shows its page there instead
  const popOut = usePopOut(
    { kind: "activity", channelId: session.channelId, sessionId: session.id },
    name,
    ACTIVITY_POP_OUT_SIZE,
  );
  const popOutActivity = () => {
    if (isFullscreen) void document.exitFullscreen().catch(() => {});
    void popOut.open();
  };

  const act = async (action: "join" | "leave") => {
    setBusy(true);
    try {
      const { session: next } = await api.activity[action](session.channelId);
      activitySessions.set(session.channelId, next);
      if (action === "join" && next && currentCall.current === session.channelId) {
        onShow();
        callContentFocus.request(session.channelId, { kind: "activity", sessionId: next.id });
      }
    } catch (error) {
      toast.error(toApiErrorResponse(error).message || "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <StageTile
      label={`${name} activity`}
      source="activity"
      rect={rect}
      onShow={focused ? undefined : onShow}
      title={
        <>
          <Gamepad2 size={15} className="shrink-0 text-primary" aria-hidden />
          <span className="truncate font-medium">{name}</span>
          <ActivityPeople people={participants} />
        </>
      }
      controls={
        <>
          {open && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void act("leave")}
              className={cn(tileButtonClass, "inline-flex items-center gap-1.5 px-2 text-xs")}>
              <DoorOpen size={14} aria-hidden /> Leave
            </button>
          )}
          {open && popOut.available && !popOut.popped && <PopOutButton onPopOut={popOutActivity} />}
          <FullscreenButton isFullscreen={isFullscreen} onToggle={onToggleFullscreen} />
        </>
      }>
      {open && popOut.popped ? (
        <PoppedOutCard onFocus={popOut.focus} onBringBack={popOut.close} />
      ) : open ? (
        <ActivitySlotBox
          sessionId={session.id}
          visible={!!rect}
          isFullscreen={isFullscreen}
          onFullscreen={(on) => {
            if (on !== isFullscreen) onToggleFullscreen();
          }}
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-4 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-primary/15 text-primary">
            <Gamepad2 size={24} aria-hidden />
          </span>
          <p className="max-w-sm text-sm text-white/70">
            {target
              ? `${list(participants.map((person) => person.name))} ${participants.length === 1 ? "has" : "have"} it open`
              : "This activity's address can't be opened here."}
          </p>
          {target && (
            <button
              type="button"
              disabled={busy}
              onClick={joined ? onShow : () => void act("join")}
              className="rounded-lg bg-primary px-5 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-60">
              {joined ? "Open activity" : "Join"}
            </button>
          )}
        </div>
      )}
    </StageTile>
  );
}

/** The space the activity's page is shown in, offered to ActivityHost for as long as this tile has it open. */
function ActivitySlotBox({
  sessionId,
  visible,
  isFullscreen,
  onFullscreen,
}: {
  sessionId: string;
  visible: boolean;
  isFullscreen: boolean;
  onFullscreen: (on: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // who offered it, so a stage mounting as another unmounts takes it over cleanly
  const [owner] = useState(() => ({}));
  const latest = useRef(onFullscreen);
  latest.current = onFullscreen;
  useLayoutEffect(() => {
    const slot: ActivitySlot = {
      sessionId,
      element: box.current!,
      visible,
      fullscreen: { isFullscreen, onChange: (on) => latest.current(on) },
    };
    activitySlots.offer(owner, slot);
  }, [owner, sessionId, visible, isFullscreen]);
  useLayoutEffect(() => () => activitySlots.offer(owner, null), [owner]);
  return <div ref={box} data-activity-slot className="relative h-full w-full" />;
}

/** the activity minimised among the call's people, shown large again by a click */
export function ActivityCard({
  session,
  serverId,
  onShow,
  className,
}: {
  session: IActivitySession;
  serverId?: number;
  onShow: () => void;
  className?: string;
}) {
  const describe = useDescribeActivityUser(serverId);
  const { name } = session.activity;
  return (
    <button
      type="button"
      onClick={onShow}
      aria-label={`Show ${name} activity`}
      className={cn(
        "flex flex-col items-center justify-center gap-2 rounded-xl border border-white/20 bg-black/40 p-2 text-white/90 hover:border-white/40",
        className,
      )}>
      <span className="grid size-9 place-items-center rounded-lg bg-primary/15 text-primary">
        <Gamepad2 size={18} aria-hidden />
      </span>
      <span className="max-w-full truncate text-xs font-medium">{name}</span>
      <ActivityPeople people={session.participantIds.map(describe)} />
    </button>
  );
}
