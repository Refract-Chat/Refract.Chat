import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import { Maximize, Minimize, SquareArrowOutUpRight } from "lucide-react";

import type { CallPerson } from "../../hooks/useCallPeople";
import type { TileRect } from "../../lib/videoGrid";
import { UserAvatar } from "../UserAvatar";
import { cn } from "../ui/utils";

/** px of a tile's title bar, which the stage leaves room for above the picture */
export const TILE_HEADER = 36;

interface StageTileProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "title"> {
  /** what the tile is, for screen readers: "Alice's stream", "Chess activity" */
  label: string;
  source: "screen" | "camera" | "activity";
  /** where the stage put it; without one it stays mounted but out of sight */
  rect?: TileRect;
  speaking?: boolean;
  /** shows it large; left out for the one that already is */
  onShow?: () => void;
  /** the start of its title bar: whose or what it is */
  title: ReactNode;
  /** the end of its title bar */
  controls?: ReactNode;
  children: ReactNode;
}

const ignoreClicksFrom = "button, input, a, [role='toolbar'], [role='menu']";

/**
 * A tile on the call's stage - a screen share, a camera or the activity - under a slim
 * title bar holding what it is and everything that can be done to it, so
 * nothing is laid over the stream or the activity's page.
 *
 * Every tile is placed by the stage, so it moves rather than mounting again
 * when the layout changes. Where it can be shown large, a click on it or
 * Enter does that; its controls keep their own clicks.
 *
 * Other props go to the tile itself, so a context menu can be its trigger.
 */
export const StageTile = forwardRef<HTMLDivElement, StageTileProps>(function StageTile(
  { label, source, rect, speaking = false, onShow, title, controls, children, className, ...props },
  ref,
) {
  return (
    <div
      {...props}
      ref={ref}
      role="group"
      tabIndex={rect ? 0 : -1}
      aria-label={label}
      aria-hidden={rect ? undefined : true}
      aria-description={onShow ? "Press Enter to show it large" : undefined}
      data-stage-tile
      data-stage-source={source}
      style={
        rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : { visibility: "hidden" }
      }
      onKeyDown={(event) => {
        if (!onShow || event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        onShow();
      }}
      onClick={(event) => {
        if (onShow && !(event.target as HTMLElement).closest(ignoreClicksFrom)) onShow();
      }}
      className={cn(
        "call-stage-tile absolute flex flex-col overflow-hidden rounded-xl border bg-black/50 shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50",
        speaking ? "border-primary ring-2 ring-primary/40" : "border-white/15",
        onShow && "cursor-pointer",
        className,
      )}>
      <div
        data-tile-bar
        className="@container flex shrink-0 items-center gap-2 border-b border-white/10 bg-black/45 px-2 text-sm text-white/90"
        style={{ height: TILE_HEADER }}>
        <div className="flex min-w-0 flex-1 items-center gap-2">{title}</div>
        {controls && (
          <div role="toolbar" aria-label={`${label} controls`} className="flex shrink-0 items-center gap-0.5">
            {controls}
          </div>
        )}
      </div>
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  );
});

export const tileButtonClass =
  "rounded-md p-1 text-white/75 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50 disabled:opacity-60";

/** whose a tile is, at the start of its title bar */
export function PersonTitle({ person }: { person: CallPerson }) {
  return (
    <>
      <UserAvatar
        userId={person.userId}
        speaking={person.speaking}
        name={person.name}
        size="sm"
        className="shrink-0"
        avatarClassName="h-5 w-5"
        fallbackClassName="text-[9px]"
      />
      <span className="truncate font-medium">
        {person.name}
        {person.isLocal && <span className="ml-1 text-xs font-normal text-white/50">(you)</span>}
      </span>
    </>
  );
}

/** the full screen button at the end of a tile's title bar */
export function FullscreenButton({ isFullscreen, onToggle }: { isFullscreen: boolean; onToggle: () => void }) {
  const label = isFullscreen ? "Exit full screen" : "Full screen";
  return (
    <button type="button" onClick={onToggle} className={tileButtonClass} aria-label={label} title={label}>
      {isFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
    </button>
  );
}

/** pops the tile's stream, camera or activity out into a window of its own (desktop app) */
export function PopOutButton({ onPopOut }: { onPopOut: () => void }) {
  return (
    <button
      type="button"
      onClick={onPopOut}
      className={tileButtonClass}
      aria-label="Pop out"
      title="Pop out into its own window">
      <SquareArrowOutUpRight size={15} />
    </button>
  );
}

/** what a tile shows while what it holds is in a window of its own */
export function PoppedOutCard({ onFocus, onBringBack }: { onFocus: () => void; onBringBack: () => void }) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-4 text-center">
      <SquareArrowOutUpRight size={36} className="text-white/40" aria-hidden />
      <p className="text-sm text-white/60">Showing in its own window</p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={onFocus}
          className="rounded-lg border border-white/25 bg-white/10 px-4 py-2 text-sm text-white hover:bg-white/20">
          Show window
        </button>
        <button
          type="button"
          onClick={onBringBack}
          className="rounded-lg border border-white/25 bg-white/15 px-4 py-2 text-sm text-white hover:bg-white/25">
          Bring it back here
        </button>
      </div>
    </div>
  );
}
