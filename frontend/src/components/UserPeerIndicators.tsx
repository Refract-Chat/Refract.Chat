import { BellOff, Eye } from "lucide-react";
import { UserActiveStatusLabels } from "@refract-chat/sdk";

import { usePeerSettings } from "../hooks/usePeerSettings";

interface UserPeerIndicatorsProps {
  userId: number;
  size?: number;
  className?: string;
}

/**
 * The small markers showing what you have done to someone: an eye when your
 * status is masked from them, a struck-through bell when they are muted.
 *
 * Renders nothing when neither applies, so it can be dropped into any user row
 * without a surrounding conditional.
 */
export function UserPeerIndicators({ userId, size = 12, className }: UserPeerIndicatorsProps) {
  const { getPeerMaskedStatus, isPeerMuted } = usePeerSettings();

  const maskedStatus = getPeerMaskedStatus(userId);
  const muted = isPeerMuted(userId);

  if (!maskedStatus && !muted) return null;

  return (
    <span className={`flex shrink-0 items-center gap-1 ${className || ""}`}>
      {maskedStatus && (
        // the icon alone does not say which way round the masking runs, so the
        // title carries the direction
        <span title={`They see you as ${UserActiveStatusLabels[maskedStatus]}`} className="flex items-center">
          <Eye
            size={size}
            className="text-sky-400/80"
            aria-label={`They see you as ${UserActiveStatusLabels[maskedStatus]}`}
          />
        </span>
      )}

      {muted && (
        <span title="Muted" className="flex items-center">
          <BellOff size={size} className="text-foreground/40" aria-label="Muted" />
        </span>
      )}
    </span>
  );
}
