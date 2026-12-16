import { useEffect, useState } from "react";
import { isLocalTrack, isRemoteTrack, Track, type Room } from "livekit-client";

import {
  CALL_STATS_INTERVAL_MS,
  readDataChannels,
  readTransport,
  type DataChannelStats,
  type TransportSample,
  type TransportStats,
} from "../lib/callStats";
import { readInboundStream, readOutboundStream, type StatsSample, type StreamStats } from "../lib/streamStats";
import { useActiveRoom } from "../lib/voice/activeRoom";

export interface CallTransport {
  name: string;
  stats: TransportStats | null;
}

export interface CallStream {
  /** the track's sid */
  key: string;
  identity: string;
  participantName: string;
  local: boolean;
  /** livekit's Track.Source */
  source: string;
  muted: boolean;
  /** end-to-end encrypted */
  encrypted: boolean;
  subscribed: boolean;
  stats: StreamStats | null;
}

export interface CallStats {
  region: string | null;
  nodeId: string | null;
  version: string | null;
  /** whether this call is end-to-end encrypted */
  endToEndEncrypted: boolean;
  transports: CallTransport[];
  dataChannels: DataChannelStats[];
  streams: CallStream[];
}

interface Samples {
  transports: Map<string, TransportSample>;
  streams: Map<string, StatsSample>;
}

/** Every transport's route and traffic, with the raw reports for anything else to be read from. */
export async function readCallTransports(room: Room, samples: Map<string, TransportSample>) {
  // livekit keeps its peer connections internal; the engine is the only way to their stats
  const manager = room.engine?.pcManager;
  const connections = manager?.subscriber
    ? [
        { name: "Receiving", connection: manager.subscriber },
        { name: "Sending", connection: manager.publisher },
      ]
    : manager?.publisher
      ? [{ name: "Connection", connection: manager.publisher }]
      : [];

  const reports: ReadonlyMap<string, any>[] = [];
  const transports: CallTransport[] = [];
  for (const { name, connection } of connections) {
    let stats: TransportStats | null = null;
    try {
      const report = await connection.getStats();
      reports.push(report);
      const reading = readTransport(report, samples.get(name) ?? null);
      if (reading) {
        samples.set(name, reading.sample);
        stats = reading.stats;
      }
    } catch {
      // closing under us; the next reading tries again
    }
    transports.push({ name, stats });
  }
  return { transports, reports };
}

async function readCallStats(room: Room, samples: Samples): Promise<CallStats> {
  const { transports, reports } = await readCallTransports(room, samples.transports);

  const participants = [room.localParticipant, ...room.remoteParticipants.values()];
  const streams = await Promise.all(
    participants.flatMap((participant) =>
      participant.getTrackPublications().map(async (publication): Promise<CallStream> => {
        const track = publication.track;
        const key = publication.trackSid;
        const kind = publication.kind === Track.Kind.Audio ? "audio" : "video";
        let stats: StreamStats | null = null;
        if (track && (isLocalTrack(track) || isRemoteTrack(track))) {
          const read = isLocalTrack(track) ? readOutboundStream : readInboundStream;
          try {
            const report = await track.getRTCStatsReport();
            const reading = report ? read(report, samples.streams.get(key) ?? null, kind) : null;
            if (reading) {
              samples.streams.set(key, reading.sample);
              stats = reading.stats;
            }
          } catch {
            // the connection closing under us; the next reading tries again
          }
        }
        return {
          key,
          identity: participant.identity,
          participantName: participant.name || participant.identity,
          local: participant.isLocal,
          source: publication.source,
          muted: publication.isMuted,
          encrypted: publication.isEncrypted,
          subscribed: !!track,
          stats,
        };
      }),
    ),
  );

  return {
    region: room.serverInfo?.region || null,
    nodeId: room.serverInfo?.nodeId || null,
    version: room.serverInfo?.version || null,
    endToEndEncrypted: room.isE2EEEnabled,
    transports,
    dataChannels: readDataChannels(reports),
    streams,
  };
}

/** The call's live connection figures (lib/callStats), read while mounted; null until the first reading. */
export function useCallStats(): CallStats | null {
  const room = useActiveRoom();
  const [stats, setStats] = useState<CallStats | null>(null);

  useEffect(() => {
    setStats(null);
    if (!room) return;
    const samples: Samples = { transports: new Map(), streams: new Map() };
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const measure = async () => {
      const next = await readCallStats(room, samples);
      if (stopped) return;
      setStats(next);
      timer = setTimeout(measure, CALL_STATS_INTERVAL_MS);
    };

    void measure();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [room]);

  return stats;
}
