import { useState, type ReactNode } from "react";
import { Info } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";
import { cn } from "./utils";

/**
 * What a setting does, behind an info icon beside its name instead of a
 * paragraph under it: a page of options stays a page of options, and the
 * explanation is there for whoever wants it. It shows on hover and on keyboard
 * focus, and on a click or tap, since a touch screen has no hover.
 *
 * The words also stay in the page, visually hidden: a screen reader reads them
 * where the paragraph used to be, and a control that named the paragraph with
 * `aria-describedby` passes the same `id` here.
 */
export function InfoHint({
  children,
  id,
  label = "More information",
  side = "top",
  className,
}: {
  children: ReactNode;
  /** for the `aria-describedby` of the control this explains */
  id?: string;
  /** names the icon for assistive technology, when several sit close together */
  label?: string;
  side?: "top" | "right" | "bottom" | "left";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip open={open} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={label}
            onClick={(event) => {
              // the tooltip would close on a click; it opens instead. Nor is the
              // click for a label or row the icon happens to sit in.
              event.preventDefault();
              event.stopPropagation();
              setOpen(true);
            }}
            className={cn(
              "ml-1.5 inline-grid size-4 shrink-0 cursor-help place-items-center rounded-full align-[-0.125em] text-foreground/45 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              className,
            )}>
            <Info size={14} aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent
          side={side}
          collisionPadding={8}
          className="max-w-xs text-left text-pretty font-normal normal-case tracking-normal">
          {children}
        </TooltipContent>
      </Tooltip>
      <span id={id} className="sr-only">
        {children}
      </span>
    </>
  );
}
