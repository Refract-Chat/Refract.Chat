import { cn } from "./ui/utils";

interface UnreadBadgeProps {
  /** unread messages, shown as a number */
  count: number;
  label?: string;
  /** unread messages that mention the user, shown as @ */
  mentions?: number;
  /**
   * "inline" sits the two pills side by side at the end of a row; "corner" pins
   * one larger alert to the top-right of a `relative` parent, combining the @
   * and unread count when both are present.
   */
  placement?: "inline" | "corner";
  /** sizes a corner alert where the default is too big, such as the dock */
  className?: string;
}

const MAX_DISPLAYED_COUNT = 99;

// min-w with centred text keeps a single character circular and lets longer
// values grow into a pill rather than clipping
const PILL =
  "inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-red-500 px-1.5 text-[11px] font-bold leading-none text-white tabular-nums";

const positive = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * The red pills for a channel, server or conversation: a count of unread
 * messages, plus an @ when any of them mention the user.
 *
 * Renders nothing at zero so callers can drop it in unconditionally.
 */
export function UnreadBadge({ count, label, mentions = 0, placement = "inline", className }: UnreadBadgeProps) {
  const unread = positive(count);
  const mentioned = positive(mentions);

  if (!unread && !mentioned) return null;

  const corner = placement === "corner";
  const countLabel = unread > MAX_DISPLAYED_COUNT ? `${MAX_DISPLAYED_COUNT}+` : String(unread);
  const unreadLabel = unread > 0 ? (label ?? `${unread} unread`) : undefined;
  const mentionLabel = mentioned > 0 ? `${mentioned} ${mentioned === 1 ? "mention" : "mentions"}` : undefined;

  if (corner) {
    const description = [unreadLabel, mentionLabel].filter(Boolean).join(", ");
    return (
      <span
        data-unread-badge="corner"
        aria-label={description}
        title={description}
        className={cn(
          "pointer-events-none absolute -right-1 -top-1 z-10 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[11px] font-bold leading-none text-white shadow-md ring-2 ring-background tabular-nums",
          className,
        )}>
        {mentioned > 0 ? (unread > 0 ? `@ ${countLabel}` : "@") : countLabel}
      </span>
    );
  }

  const mentionPill = mentioned > 0 && (
    <span aria-label={mentionLabel} className={PILL}>
      @
    </span>
  );

  const countPill = unread > 0 && (
    <span aria-label={unreadLabel} className={PILL}>
      {countLabel}
    </span>
  );

  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {mentionPill}
      {countPill}
    </span>
  );
}
