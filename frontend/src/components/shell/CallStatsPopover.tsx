import { lazy, Suspense, type ReactElement } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

// loaded on opening: it brings livekit and the charts, which the app must not load before a call needs them
const CallStatsPanel = lazy(() => import("./CallStatsPanel").then((module) => ({ default: module.CallStatsPanel })));

/** The connection status panel; its live figures are only read while it is open. */
export function CallStatsPopover({ trigger, serverId }: { trigger: ReactElement; serverId?: number | null }) {
  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        collisionPadding={12}
        className="max-h-[calc(100vh-24px)] w-[22rem] max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl p-2.5">
        <Suspense fallback={<p className="text-muted-foreground text-xs">Loading…</p>}>
          <CallStatsPanel serverId={serverId} />
        </Suspense>
      </PopoverContent>
    </Popover>
  );
}
