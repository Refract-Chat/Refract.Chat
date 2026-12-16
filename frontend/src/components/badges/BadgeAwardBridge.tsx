import { useEffect, useRef, type CSSProperties } from "react";
import { toast } from "sonner";
import { api, SocketEventType, type IBadgeAwardedEvent, type IOwnBadge } from "@refract-chat/sdk";

import { useCurrentUser, useIsDoNotDisturb, useOwnStatus } from "../../hooks/useCurrentUser";
import { useSocket } from "../../contexts/SocketContext";
import { appAudio } from "../../lib/audio";
import { BadgeIcon } from "./BadgeIcon";
import { preventToastClickAfterSwipe, ToastDismissButton } from "../ToastControls";

const SHOW_MS = 7000;
// several badges at once (a rule sweep, or coming back to a few) chime once
const CHIME_GAP_MS = 1500;

/**
 * "Badge unlocked", like a game achievement, whenever you are given a badge.
 *
 * Badges arrive live as BADGE_AWARDED; ones given while you were away are
 * still unseen, so they are fetched on startup and shown then. Each is marked
 * seen once shown, so another device or a reload does not show it again, and
 * the toast id keeps the live event and the startup fetch from doubling up.
 */
export function BadgeAwardBridge(): null {
  const { socket } = useSocket();
  const currentUser = useCurrentUser();
  const currentUserStatus = useOwnStatus();
  const isDoNotDisturb = useIsDoNotDisturb();
  const shown = useRef(new Set<number>());
  const lastChime = useRef(0);
  useEffect(() => {
    if (currentUserStatus === "dnd") shown.current.forEach((id) => toast.dismiss(`badge-unlocked-${id}`));
  }, [currentUserStatus]);

  useEffect(() => {
    if (!currentUser?.id) return;
    let cancelled = false;

    const announce = (badges: IOwnBadge[]) => {
      if (isDoNotDisturb()) return;
      const fresh = badges.filter((badge) => !shown.current.has(badge.badgeId));
      if (fresh.length === 0) return;
      fresh.forEach((badge) => {
        shown.current.add(badge.badgeId);
        toast.custom((id) => <BadgeUnlocked badge={badge} onDismiss={() => toast.dismiss(id)} />, {
          id: `badge-unlocked-${badge.badgeId}`,
          duration: SHOW_MS,
          // the popup is its own card; the toaster's card around it would show as a second box
          classNames: { toast: "!border-0 !bg-transparent !p-0 !shadow-none !backdrop-blur-none" },
        });
      });
      if (Date.now() - lastChime.current > CHIME_GAP_MS) {
        lastChime.current = Date.now();
        appAudio.play("achievement");
      }
      api.user.markBadgesSeen(fresh.map((badge) => badge.badgeId)).catch(() => undefined);
    };

    api.user.getOwnBadges().then(
      ({ badges }) => !cancelled && announce(badges.filter((badge) => !badge.seen)),
      () => undefined,
    );
    const unsubscribe = socket.on(SocketEventType.BADGE_AWARDED, (data: IBadgeAwardedEvent) => {
      if (data?.badge) announce([data.badge]);
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [socket, currentUser?.id]);

  return null;
}

function BadgeUnlocked({ badge, onDismiss }: { badge: IOwnBadge; onDismiss: () => void }) {
  const detail = badge.reason || badge.description;
  return (
    <div
      role="status"
      data-testid="badge-unlocked"
      onClick={onDismiss}
      onClickCapture={preventToastClickAfterSwipe}
      className="badge-unlocked relative flex w-[min(360px,calc(100vw-48px))] cursor-pointer items-center gap-3 rounded-xl border border-foreground/10 bg-popover/95 p-3 pr-11 text-popover-foreground shadow-2xl glass-menu"
      style={badge.color ? ({ "--badge-glow": badge.color } as CSSProperties) : undefined}>
      <ToastDismissButton onDismiss={onDismiss} />
      <span className="badge-unlocked-icon grid h-14 w-14 shrink-0 place-items-center rounded-lg bg-foreground/10">
        <BadgeIcon badge={badge} className="h-9 w-9 text-3xl leading-none" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-foreground/60">
          {badge.auto ? "Badge unlocked" : "You got a badge"}
          {badge.serverName ? ` · ${badge.serverName}` : ""}
        </p>
        <p className="truncate font-semibold">{badge.name}</p>
        {detail && <p className="line-clamp-2 text-xs text-foreground/65">{detail}</p>}
      </div>
      <span className="badge-unlocked-shine" aria-hidden />
      <span className="badge-unlocked-timer" style={{ animationDuration: `${SHOW_MS}ms` }} aria-hidden />
    </div>
  );
}
