import { useEffect } from "react";
import { useRoomContext } from "@livekit/components-react";
import { ConnectionState } from "livekit-client";

import { readCallTransports } from "../hooks/useCallStats";
import { CALL_HISTORY_INTERVAL_MS, callHistory, callHistoryPoint, type TransportSample } from "../lib/callStats";

/** Records the call for the status panel's graphs, from the start of the call so they have a past when opened. */
export function CallHistoryBridge(): null {
  const room = useRoomContext();

  useEffect(() => {
    if (!room) return;
    const samples = new Map<string, TransportSample>();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const measure = async () => {
      if (room.state === ConnectionState.Connected) {
        const { transports } = await readCallTransports(room, samples);
        if (stopped) return;
        const point = callHistoryPoint(transports.map((transport) => transport.stats));
        if (point) callHistory.push(point);
      }
      timer = setTimeout(measure, CALL_HISTORY_INTERVAL_MS);
    };

    void measure();
    return () => {
      stopped = true;
      clearTimeout(timer);
      callHistory.clear();
    };
  }, [room]);

  return null;
}
