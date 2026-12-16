import { Skeleton } from "../ui/skeleton";

// Kept apart from the charts (and recharts), so the admin dialog can show it while the dashboard itself downloads.

const CHART_SHAPES = [
  "polygon(0 70%, 20% 55%, 40% 62%, 60% 35%, 80% 45%, 100% 20%, 100% 100%, 0 100%)",
  "polygon(0 40%, 20% 50%, 40% 30%, 60% 45%, 80% 25%, 100% 35%, 100% 100%, 0 100%)",
];

/** the window controls' place in the toolbar */
export function AnalyticsControlsSkeleton() {
  return (
    <div aria-hidden="true" className="space-y-2">
      <Skeleton className="h-7 w-80 max-w-full rounded-lg" />
      <Skeleton className="h-2.5 w-64 max-w-full" />
    </div>
  );
}

function PanelSkeleton({ shape }: { shape: string }) {
  return (
    <div className="rounded-lg border border-foreground/10 p-4">
      <Skeleton className="h-3.5 w-36" />
      <Skeleton className="mt-2 h-2.5 w-60 max-w-full" />
      <div className="relative mt-4 h-52 overflow-hidden">
        {[0, 1, 2, 3].map((line) => (
          <div
            key={line}
            aria-hidden="true"
            className="absolute inset-x-0 border-t border-dashed border-foreground/[0.06]"
            style={{ top: `${12 + line * 24}%` }}
          />
        ))}
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 animate-pulse bg-gradient-to-t from-foreground/[0.08] to-transparent motion-reduce:animate-none"
          style={{ height: "70%", clipPath: shape }}
        />
      </div>
      <div className="mt-3 flex gap-4">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-3 w-20" />
      </div>
    </div>
  );
}

/** the facts strip and a group of charts, while the first snapshot loads */
export function AnalyticsBodySkeleton() {
  return (
    <div role="status" className="space-y-5">
      <span className="sr-only">Loading instance analytics…</span>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-foreground/10 bg-foreground/10 sm:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="bg-background p-3">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-2 h-6 w-16" />
            <Skeleton className="mt-2 h-2.5 w-24" />
          </div>
        ))}
      </div>
      {[0, 1].map((group) => (
        <div key={group} className="space-y-3">
          <div className="border-b border-foreground/10 pb-2">
            <Skeleton className="h-3.5 w-32" />
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <PanelSkeleton shape={CHART_SHAPES[0]} />
            <PanelSkeleton shape={CHART_SHAPES[1]} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** the whole page, before the dashboard's code has arrived */
export function AnalyticsSkeleton() {
  return (
    <div className="space-y-5 pb-4">
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Skeleton className="h-7 w-32" />
            <Skeleton className="mt-2 h-3 w-52" />
          </div>
          <Skeleton className="h-8 w-48 rounded-lg" />
        </div>
        <div className="border-y border-foreground/10 py-3">
          <AnalyticsControlsSkeleton />
        </div>
      </div>
      <AnalyticsBodySkeleton />
    </div>
  );
}
