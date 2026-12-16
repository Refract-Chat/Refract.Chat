import { Activity } from "lucide-react";
import type { Track } from "livekit-client";

import { useLivekit } from "../../contexts/LivekitContext";
import { useStreamStats } from "../../hooks/useStreamStats";
import { formatBitrate, isHeldBack, type StreamStats } from "../../lib/streamStats";
import { cn } from "../ui/utils";

interface StreamStatsBadgeProps {
  /** the share's video track: your own, or one you are receiving */
  track: Track | undefined;
  /** the share is yours, so the figures are what you send */
  isLocal: boolean;
  /** read only while the share is shown */
  enabled: boolean;
}

const LIMITATIONS = {
  cpu: "Held back by the processor. A lower quality or frame rate, or the Automatic codec, can help.",
  bandwidth: "Held back by the connection's bandwidth.",
  other: "Held back by the browser.",
} as const;

const fpsText = (stats: StreamStats) => (stats.fps === null ? "–" : String(Math.round(stats.fps)));

function encoderText(stats: StreamStats): string {
  const kind = stats.hardware === true ? "Hardware" : stats.hardware === false ? "Software" : "Unknown";
  return stats.implementation && stats.implementation !== "unknown" ? `${kind} (${stats.implementation})` : kind;
}

/**
 * A screen share's live frame rate and bitrate, in its title bar: what you are
 * sending of your own share, or receiving of someone else's. The rest (size,
 * codec, encoder or decoder, packet loss, and for your own share what you
 * chose and anything holding it back) is listed beneath it on hover or focus.
 * It turns amber only when the browser says it is cutting the picture back.
 *
 * Like the viewers badge beside it, the list opens inside the stage rather
 * than in a portal, so it still shows when the stage is full screen.
 */
export function StreamStatsBadge({ track, isLocal, enabled }: StreamStatsBadgeProps) {
  const { screenShareSettings } = useLivekit();
  const stats = useStreamStats(track, enabled);
  if (!stats) return null;

  const held = isHeldBack(stats);
  const bitrate = stats.bitrate === null ? null : formatBitrate(stats.bitrate);
  const summary = `${fpsText(stats)} frames per second${bitrate ? `, ${bitrate}` : ""}${held ? ", held back" : ""}`;
  const rows: Array<[string, string]> = [
    ["Frame rate", `${fpsText(stats)} fps`],
    ["Bitrate", bitrate ?? "–"],
    ["Resolution", stats.width && stats.height ? `${stats.width}×${stats.height}` : "–"],
    ["Codec", stats.codec ?? "–"],
    [isLocal ? "Encoder" : "Decoder", encoderText(stats)],
  ];
  if (isLocal) rows.push(["Chosen", `${screenShareSettings.quality} · ${screenShareSettings.frameRate} fps`]);
  if (stats.packetLoss !== null) rows.push(["Packet loss", `${stats.packetLoss.toFixed(1)}%`]);

  return (
    <div data-stream-stats className="group/stats relative shrink-0">
      <button
        type="button"
        aria-label={summary}
        className={cn(
          "flex items-center gap-1 rounded-full border bg-black/40 px-2 py-0.5 text-xs font-medium tabular-nums transition-colors hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50",
          held ? "border-amber-500/40 text-amber-300" : "border-white/20 text-white/90",
        )}>
        <Activity size={12} className="shrink-0" />
        <span>{fpsText(stats)} fps</span>
        {bitrate && <span className="hidden text-white/60 @md:inline">· {bitrate}</span>}
      </button>

      {/* shown while the badge is hovered or focused; the padding bridges the
          gap to it, so moving onto the list does not close it */}
      <div
        aria-hidden
        className="invisible absolute left-0 top-full z-20 pt-2 opacity-0 transition-[opacity,visibility] group-focus-within/stats:visible group-focus-within/stats:opacity-100 group-hover/stats:visible group-hover/stats:opacity-100">
        <div className="w-64 rounded-lg border border-white/20 bg-black/80 p-2 shadow-lg">
          <p className="px-0.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-white/50">
            {isLocal ? "Sending" : "Receiving"}
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 px-0.5 text-xs">
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-white/50">{label}</dt>
                <dd className="min-w-0 break-words tabular-nums text-white/90">{value}</dd>
              </div>
            ))}
          </dl>
          {stats.limitation && (
            <p className={cn("mt-2 px-0.5 text-xs", held ? "text-amber-300" : "text-white/60")}>
              {LIMITATIONS[stats.limitation]}
            </p>
          )}
          <p className="mt-2 px-0.5 text-[11px] text-white/50">
            The frame rate falls while the screen is still; that is normal for a screen share.
          </p>
        </div>
      </div>
    </div>
  );
}
