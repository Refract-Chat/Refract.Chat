/**
 * Voice ping: the round trip between this client and the voice server, as the
 * call bar shows it. Read from the ICE candidate pair WebRTC chose, so it times
 * the path the call's audio actually takes (direct UDP, or the TURN relay when
 * that is all that got through) rather than the signalling websocket.
 */

/** how often the shown ping refreshes; each reading is the mean over the whole interval */
export const VOICE_PING_INTERVAL_MS = 60_000;

/** a candidate pair's round trip counters at one moment */
export interface RttSample {
  /** the pair they belong to; after an ICE restart a new pair starts its own count */
  pairId: string;
  /** seconds, summed over every connectivity check this pair has had answered */
  total: number;
  responses: number;
  /** seconds, the latest answered check alone */
  current: number | null;
}

export type PingQuality = "good" | "fair" | "poor";

const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** The candidate pair carrying the connection, if one has been chosen. */
export function selectedCandidatePair(report: ReadonlyMap<string, any>): any {
  let pair: any;
  for (const stat of report.values()) {
    if (stat?.type === "transport" && stat.selectedCandidatePairId) {
      pair = report.get(stat.selectedCandidatePairId);
      if (pair) break;
    }
  }
  // Firefox reports no transport and marks the pair itself instead
  if (!pair) {
    for (const stat of report.values()) {
      if (stat?.type === "candidate-pair" && (stat.selected || (stat.nominated && stat.state === "succeeded"))) {
        pair = stat;
        break;
      }
    }
  }
  return pair ?? null;
}

/** The counters of the pair carrying the connection, or null until one has answered a check. */
export function selectedPairRtt(report: ReadonlyMap<string, any>): RttSample | null {
  const pair = selectedCandidatePair(report);
  if (!pair) return null;
  const responses = number(pair.responsesReceived) ?? 0;
  const current = number(pair.currentRoundTripTime);
  if (!responses && current == null) return null;
  return { pairId: String(pair.id), total: number(pair.totalRoundTripTime) ?? 0, responses, current };
}

/**
 * The ping in whole milliseconds: the mean of the checks answered since the
 * previous sample, so one slow check does not set the figure for a minute.
 * Falls back to the latest check when none were answered in between, or the
 * browser gave no running total to average.
 */
export function pingBetween(previous: RttSample | null, next: RttSample): number | null {
  const since = previous?.pairId === next.pairId ? previous : null;
  const answered = next.responses - (since?.responses ?? 0);
  const total = next.total - (since?.total ?? 0);
  if (answered > 0 && total > 0) return Math.round((total / answered) * 1000);
  return next.current == null ? null : Math.round(next.current * 1000);
}

export function pingQuality(ms: number): PingQuality {
  return ms <= 100 ? "good" : ms <= 250 ? "fair" : "poor";
}

/** Held outside React so the bridge inside the room can feed the call bar outside it. Bound for useSyncExternalStore. */
export class VoicePingStore {
  private current: number | null = null;
  private listeners = new Set<() => void>();

  get = (): number | null => this.current;

  set = (ms: number | null) => {
    if (ms === this.current) return;
    this.current = ms;
    for (const listener of this.listeners) listener();
  };

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
}

export const voicePing = new VoicePingStore();
