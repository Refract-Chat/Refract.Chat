import { useId } from "react";
import { AVATAR_SHAPE_PATHS, type IAnalyticsCategory, type IAvatarShape } from "@refract-chat/sdk";

import { WIDGET_LABELS } from "./AnalyticsControls";

const pathOf = (key: string) => AVATAR_SHAPE_PATHS[key as IAvatarShape] ?? AVATAR_SHAPE_PATHS.circle;
const percent = (value: number, total: number) => Math.round((value / total) * 100);

/** what the winning shape's share earns it, in a line */
function verdict(top: IAnalyticsCategory, runnerUp: IAnalyticsCategory | undefined, total: number) {
  const share = percent(top.value, total);
  if (!runnerUp) return "Unanimous. Every single profile.";
  const rival = `${runnerUp.label} ${percent(runnerUp.value, total)}%`;
  if (runnerUp.value === top.value) return `Dead heat with ${rival}. Somebody break the tie.`;
  if (share >= 75) return `A landslide at ${share}%. ${rival} never stood a chance.`;
  if (share >= 50) return `${share}% of profiles, comfortably ahead of ${rival}.`;
  return `Only ${share}%, but it's enough. ${rival} close behind.`;
}

/**
 * The community's favourite picture shape, as a cell of the facts strip: the
 * winner drawn beside its name, and how it won.
 */
export function FavouriteShape({
  items,
  collecting,
  className = "",
}: {
  items: IAnalyticsCategory[];
  collecting: boolean;
  className?: string;
}) {
  const gradient = `${useId().replace(/:/g, "")}-shape`;
  const shapes = items.filter((item) => item.value > 0).sort((a, b) => b.value - a.value);
  const total = shapes.reduce((sum, item) => sum + item.value, 0);
  const [top, runnerUp] = shapes;
  return (
    <div role="region" aria-label={WIDGET_LABELS.avatars} className={`group min-w-0 bg-background p-3 ${className}`}>
      <dt className="truncate text-xs text-foreground/55">Favourite shape</dt>
      {top ? (
        <>
          <dd className="mt-1 flex items-center gap-2">
            {/* a little turn on hover, nothing that moves on its own */}
            <svg
              viewBox="0 0 100 100"
              aria-hidden="true"
              className="h-6 w-6 shrink-0 overflow-visible transition-transform duration-300 group-hover:-rotate-12 group-hover:scale-110 motion-reduce:transition-none">
              <defs>
                <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="var(--chart-2)" />
                  <stop offset="100%" stopColor="var(--chart-4)" />
                </linearGradient>
              </defs>
              <path d={pathOf(top.key)} fill={`url(#${gradient})`} />
            </svg>
            <span className="truncate text-xl font-semibold tracking-tight text-foreground">{top.label}</span>
          </dd>
          <dd className="mt-1 text-[11px] leading-snug text-foreground/45">{verdict(top, runnerUp, total)}</dd>
        </>
      ) : (
        <dd className="mt-1 text-[11px] leading-snug text-foreground/45">
          {collecting ? "No shaped pictures yet. The first one takes the crown." : "Shape collection is off."}
        </dd>
      )}
    </div>
  );
}
