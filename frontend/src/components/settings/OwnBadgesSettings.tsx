import { useCallback, useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { toast } from "sonner";
import { api, INSTANCE_BADGE_SCOPE, SocketEventType, toApiErrorResponse, type IOwnBadge } from "@refract-chat/sdk";

import { useSocket } from "../../contexts/SocketContext";
import { BadgeIcon } from "../badges/BadgeIcon";

/**
 * The badges you hold, and whether each shows on your profile.
 *
 * Anyone who can give a badge can give it to you, so you decide what your
 * profile shows. A server's badges only ever show to people in that server.
 */
export function OwnBadgesSettings() {
  const { socket } = useSocket();
  const [badges, setBadges] = useState<IOwnBadge[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(() => {
    api.user.getOwnBadges().then(
      ({ badges }) => {
        setBadges(badges);
        setError(null);
      },
      (loadError) => setError(toApiErrorResponse(loadError).message || "Your badges could not be loaded."),
    );
  }, []);

  useEffect(load, [load]);

  // given or taken away while this is open
  useEffect(() => {
    const unsubscribeHolder = socket.on(SocketEventType.USER_BADGES_CHANGED, load);
    const unsubscribeBadge = socket.on(SocketEventType.BADGE_UPDATED, load);
    return () => {
      unsubscribeHolder();
      unsubscribeBadge();
    };
  }, [socket, load]);

  const toggle = async (badge: IOwnBadge) => {
    setBusy(badge.badgeId);
    try {
      const { badge: updated } = await api.user.setBadgeHidden(badge.badgeId, !badge.hidden);
      setBadges((current) => current?.map((item) => (item.badgeId === updated.badgeId ? updated : item)) ?? null);
    } catch (toggleError) {
      toast.error(toApiErrorResponse(toggleError).message || "That badge could not be changed.");
    } finally {
      setBusy(null);
    }
  };

  if (error) return <p className="text-sm text-red-400">{error}</p>;
  if (!badges) return <p className="text-sm text-foreground/50">Loading your badges…</p>;
  if (badges.length === 0) {
    return (
      <p className="text-sm text-foreground/50">
        You have no badges yet. Servers and this instance give them out for events, contests and discoveries.
      </p>
    );
  }

  return (
    <ul className="space-y-2">
      {badges.map((badge) => (
        <li
          key={badge.badgeId}
          className="flex items-center gap-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3"
          data-hidden={badge.hidden || undefined}>
          <span
            className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-foreground/10"
            style={{ boxShadow: badge.color ? `inset 0 0 0 1px ${badge.color}` : undefined }}>
            <BadgeIcon badge={badge} className="h-6 w-6 text-xl" />
          </span>
          <div className="min-w-0 flex-1">
            <p
              className={
                badge.hidden ? "text-sm font-medium text-foreground/50" : "text-sm font-medium text-foreground"
              }>
              {badge.name}
            </p>
            <p className="truncate text-xs text-foreground/50">
              {badge.serverId === INSTANCE_BADGE_SCOPE ? "Instance badge" : `From ${badge.serverName ?? "a server"}`}
              {badge.reason ? ` · ${badge.reason}` : badge.description ? ` · ${badge.description}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void toggle(badge)}
            disabled={busy === badge.badgeId}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-foreground/10 px-2.5 py-1.5 text-xs text-foreground/80 hover:bg-foreground/10 disabled:opacity-50">
            {badge.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
            {badge.hidden ? "Hidden" : "Shown"}
          </button>
        </li>
      ))}
    </ul>
  );
}
