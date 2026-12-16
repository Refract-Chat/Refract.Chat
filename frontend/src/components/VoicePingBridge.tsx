import { useEffect } from "react";
import { useRoomContext } from "@livekit/components-react";
import { ConnectionState, RoomEvent, type Room } from "livekit-client";

import { pingBetween, selectedPairRtt, voicePing, VOICE_PING_INTERVAL_MS, type RttSample } from "../lib/voicePing";

// how soon to look again while the connection has no answered check yet
const RETRY_MS = 3_000;

async function readRtt(room: Room): Promise<RttSample | null> {
  // livekit keeps its peer connections internal; the engine is the only way to their stats
  const transports = room.engine?.pcManager;
  // the subscriber carries the call's incoming audio; in single connection mode there is only the publisher
  for (const transport of [transports?.subscriber, transports?.publisher]) {
    if (!transport) continue;
    try {
      const sample = selectedPairRtt(await transport.getStats());
      if (sample) return sample;
    } catch {
      // closing under us; the next reading tries again
    }
  }
  return null;
}

/** Measures the call's ping once a minute for the call bar, while connected. */
export function VoicePingBridge(): null {
  const room = useRoomContext();

  useEffect(() => {
    if (!room) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previous: RttSample | null = null;
    // a reading still in flight when the connection changes is dropped
    let generation = 0;

    const measure = async () => {
      const run = generation;
      const sample = await readRtt(room);
      if (run !== generation) return;
      const ms = sample ? pingBetween(previous, sample) : null;
      if (sample) previous = sample;
      // a failed read keeps the last figure rather than blinking it away
      if (ms != null) voicePing.set(ms);
      timer = setTimeout(measure, ms == null ? RETRY_MS : VOICE_PING_INTERVAL_MS);
    };

    // a reconnect can land on a new candidate pair, so the average starts over
    const restart = () => {
      clearTimeout(timer);
      generation += 1;
      previous = null;
      voicePing.set(null);
      if (room.state === ConnectionState.Connected) void measure();
    };

    room.on(RoomEvent.ConnectionStateChanged, restart);
    restart();
    return () => {
      generation += 1;
      clearTimeout(timer);
      room.off(RoomEvent.ConnectionStateChanged, restart);
      voicePing.set(null);
    };
  }, [room]);

  return null;
}
