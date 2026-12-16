import { Award } from "lucide-react";
import type { IMedia } from "@refract-chat/sdk";

import { getAssetUrl } from "../../lib/media";
import { cn } from "../ui/utils";

interface BadgeIconProps {
  badge: { name: string; icon: IMedia | null; emoji: string | null; color?: string | null };
  className?: string;
}

/** A badge's picture: its uploaded icon, else its emoji, else a ribbon in its colour. */
export function BadgeIcon({ badge, className }: BadgeIconProps) {
  const iconUrl = getAssetUrl(badge.icon);
  if (iconUrl) {
    return <img src={iconUrl} alt="" draggable={false} className={cn("profile-badge-icon", className)} />;
  }
  if (badge.emoji) {
    return (
      <span className={cn("profile-badge-emoji", className)} aria-hidden>
        {badge.emoji}
      </span>
    );
  }
  return (
    <Award
      aria-hidden
      className={cn("profile-badge-icon", className)}
      style={{ color: badge.color ?? "currentColor" }}
      strokeWidth={2}
    />
  );
}

/** A badge's picture on a rounded tile, ringed in its colour; for lists and editors rather than profiles. */
export function BadgeTile({
  badge,
  className,
}: {
  badge: { name: string; icon: IMedia | null; emoji: string | null; color: string | null };
  className?: string;
}) {
  return (
    <span
      className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-foreground/10", className)}
      style={{ boxShadow: badge.color ? `inset 0 0 0 1px ${badge.color}` : undefined }}>
      <BadgeIcon badge={badge} className="h-6 w-6 text-xl" />
    </span>
  );
}
