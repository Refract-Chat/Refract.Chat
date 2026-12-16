import { useEffect, useState } from "react";
import { isLocalTrack, isRemoteTrack, type Track } from "livekit-client";

import {
  readInboundStream,
  readOutboundStream,
  STREAM_STATS_INTERVAL_MS,
  type StatsSample,
  type StreamStats,
} from "../lib/streamStats";

/**
 * A shown screen share's live figures (lib/streamStats): what your own share
 * is sending, or what you are receiving of someone else's. Read once a second
 * while enabled; null until the first reading, and whenever off.
 */
export function useStreamStats(track: Track | undefined, enabled: boolean): StreamStats | null {
  const [stats, setStats] = useState<StreamStats | null>(null);

  useEffect(() => {
    setStats(null);
    if (!enabled || !track || !(isLocalTrack(track) || isRemoteTrack(track))) return;
    const read = isLocalTrack(track) ? readOutboundStream : readInboundStream;
    let previous: StatsSample | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const measure = async () => {
      try {
        const report = await track.getRTCStatsReport();
        if (stopped) return;
        const reading = report ? read(report, previous) : null;
        if (reading) {
          previous = reading.sample;
          setStats(reading.stats);
        }
      } catch {
        // the connection closing under us; the next reading tries again
      }
      if (!stopped) timer = setTimeout(measure, STREAM_STATS_INTERVAL_MS);
    };

    void measure();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [track, enabled]);

  return stats;
}
