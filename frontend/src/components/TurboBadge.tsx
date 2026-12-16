import { Crown } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { cn } from "./ui/utils";
import "../styles/turbo-badge.css";

export const TURBO_BADGE_DESCRIPTION = "Oooo Shiny";

/** A built-in account badge, shared by every avatar and the profile's badge row. */
export function TurboBadge({ overlay = true, className }: { overlay?: boolean; className?: string }) {
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <span
          className={cn("turbo-badge", overlay && "turbo-badge-overlay", className)}
          role="img"
          tabIndex={0}
          aria-label="Turbo Pro Max"
          data-turbo-badge>
          <Crown aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={5} className="turbo-badge-tooltip">
        <p className="font-semibold">Turbo Pro Max</p>
        <p>{TURBO_BADGE_DESCRIPTION}</p>
      </TooltipContent>
    </Tooltip>
  );
}
