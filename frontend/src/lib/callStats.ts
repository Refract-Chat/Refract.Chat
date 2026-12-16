/**
 * The call's connection, as the connection status panel shows it: for each
 * WebRTC transport the route it took and the traffic on it, and what the data
 * channels have carried. Rates are worked out between two readings, so the
 * first reading has none. Per-stream figures come from lib/streamStats.
 */
import { number, rate } from "./streamStats.ts";
import { selectedCandidatePair } from "./voicePing.ts";

/** how often the open panel refreshes */
export const CALL_STATS_INTERVAL_MS = 2_000;

/** the counters of one reading, kept to work out rates against the next */
export interface TransportSample {
  /** the pair they belong to; after an ICE restart a new pair starts its own count */
  pairId: string;
  /** milliseconds, as the stats report them */
  timestamp: number;
  bytesSent: number;
  bytesReceived: number;
}

export interface TransportStats {
  /** the latest answered check, unlike the call bar's minute average */
  roundTripMs: number | null;
  /** "udp", "tcp" */
  protocol: string | null;
  /** whether the traffic goes through a TURN relay */
  relayed: boolean;
  /** "203.0.113.5:7882" */
  remoteAddress: string | null;
  /** bits per second */
  sendBitrate: number | null;
  receiveBitrate: number | null;
  /** the browser's estimate of what the path can carry, bits per second */
  availableSendBitrate: number | null;
  availableReceiveBitrate: number | null;
  /** the cipher protecting the media between this client and the server, where the browser says */
  srtpCipher: string | null;
}

export interface TransportReading {
  stats: TransportStats;
  sample: TransportSample;
}

export interface DataChannelStats {
  /** "_reliable", "_lossy" */
  label: string;
  bytesSent: number;
  bytesReceived: number;
  messagesSent: number;
  messagesReceived: number;
}

const bits = (bytesPerSecond: number | null): number | null => (bytesPerSecond === null ? null : bytesPerSecond * 8);

/** One transport's route and traffic, or null until it has chosen a candidate pair. */
export function readTransport(
  report: ReadonlyMap<string, any>,
  previous: TransportSample | null,
): TransportReading | null {
  const pair = selectedCandidatePair(report);
  if (!pair) return null;
  const local = report.get(pair.localCandidateId);
  const remote = report.get(pair.remoteCandidateId);
  const pairId = String(pair.id);
  const timestamp = number(pair.timestamp) ?? 0;
  const bytesSent = number(pair.bytesSent) ?? 0;
  const bytesReceived = number(pair.bytesReceived) ?? 0;
  const since = previous?.pairId === pairId ? previous : null;
  const seconds = since ? (timestamp - since.timestamp) / 1000 : 0;
  const roundTrip = number(pair.currentRoundTripTime);
  const address = remote?.address ?? remote?.ip;
  const srtpCipher = [...report.values()].find((stat) => stat?.type === "transport")?.srtpCipher;
  return {
    stats: {
      roundTripMs: roundTrip === null ? null : Math.round(roundTrip * 1000),
      protocol: typeof local?.protocol === "string" ? local.protocol : null,
      relayed: local?.candidateType === "relay" || remote?.candidateType === "relay",
      remoteAddress: address ? `${address}${remote.port ? `:${remote.port}` : ""}` : null,
      sendBitrate: bits(rate(bytesSent, since?.bytesSent, seconds)),
      receiveBitrate: bits(rate(bytesReceived, since?.bytesReceived, seconds)),
      availableSendBitrate: number(pair.availableOutgoingBitrate),
      availableReceiveBitrate: number(pair.availableIncomingBitrate),
      srtpCipher: typeof srtpCipher === "string" ? srtpCipher : null,
    },
    sample: { pairId, timestamp, bytesSent, bytesReceived },
  };
}

/** The data channels across the transports; one label can be open on each, so they are counted together. */
export function readDataChannels(reports: ReadonlyMap<string, any>[]): DataChannelStats[] {
  const channels = new Map<string, DataChannelStats>();
  for (const report of reports) {
    for (const stat of report.values()) {
      if (stat?.type !== "data-channel") continue;
      const label = String(stat.label);
      const channel = channels.get(label) ?? {
        label,
        bytesSent: 0,
        bytesReceived: 0,
        messagesSent: 0,
        messagesReceived: 0,
      };
      channel.bytesSent += number(stat.bytesSent) ?? 0;
      channel.bytesReceived += number(stat.bytesReceived) ?? 0;
      channel.messagesSent += number(stat.messagesSent) ?? 0;
      channel.messagesReceived += number(stat.messagesReceived) ?? 0;
      channels.set(label, channel);
    }
  }
  return [...channels.values()];
}

/** what the status panel's graphs plot: one point per interval, for the last ten minutes */
export const CALL_HISTORY_INTERVAL_MS = 10_000;
export const CALL_HISTORY_POINTS = 60;

export interface CallHistoryPoint {
  pingMs: number | null;
  /** bits per second, across every transport */
  inBitrate: number | null;
  outBitrate: number | null;
}

const total = (values: (number | null)[]): number | null => {
  const known = values.filter((value) => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
};

/** The call as a whole at one reading, or null when no transport had anything to report. */
export function callHistoryPoint(transports: (TransportStats | null)[]): CallHistoryPoint | null {
  const pingMs = transports.find((transport) => transport?.roundTripMs != null)?.roundTripMs ?? null;
  const inBitrate = total(transports.map((transport) => transport?.receiveBitrate ?? null));
  const outBitrate = total(transports.map((transport) => transport?.sendBitrate ?? null));
  return pingMs === null && inBitrate === null && outBitrate === null ? null : { pingMs, inBitrate, outBitrate };
}

/** Held outside React so the bridge inside the room can feed the panel. Bound for useSyncExternalStore. */
export class CallHistoryStore {
  private points: readonly CallHistoryPoint[] = [];
  private listeners = new Set<() => void>();

  get = (): readonly CallHistoryPoint[] => this.points;

  push = (point: CallHistoryPoint) => {
    this.points = [...this.points, point].slice(-CALL_HISTORY_POINTS);
    this.notify();
  };

  clear = () => {
    if (!this.points.length) return;
    this.points = [];
    this.notify();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify() {
    for (const listener of this.listeners) listener();
  }
}

export const callHistory = new CallHistoryStore();

/** "1.4 MB", "820 KB" */
export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${Math.round(bytes / 1_000)} KB`;
}
