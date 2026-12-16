/**
 * How a screen share is actually going, as its tile shows it: the frame rate,
 * bitrate and size being sent (to the sharer) or received (to a viewer), the
 * codec and whether a hardware encoder or decoder is doing the work, and what,
 * if anything, the browser says is holding the picture back.
 *
 * Read from WebRTC's own stats for the one track, so the figures are what goes
 * over the wire, not what was asked for. Rates are worked out between two
 * readings, so the first reading has none.
 */

/** how often a shown stream's figures refresh */
export const STREAM_STATS_INTERVAL_MS = 1_000;

/** the counters of one reading, kept to work out rates against the next */
export interface StatsSample {
  /** milliseconds, as the stats report them */
  timestamp: number;
  /** all the stream's bytes so far, every simulcast layer's together */
  bytes: number;
  /** the frames counted so far, and the layer they were counted on */
  frames: number | null;
  layer: string | null;
  packetsLost: number | null;
  packetsReceived: number | null;
}

export type StreamKind = "audio" | "video";

/** what is holding a sent picture back, as the browser reports it */
export type QualityLimitation = "cpu" | "bandwidth" | "other";

export interface StreamStats {
  fps: number | null;
  /** bits per second */
  bitrate: number | null;
  width: number | null;
  height: number | null;
  /** e.g. "VP8", "H264" */
  codec: string | null;
  /** the browser's name for the encoder or decoder, such as "libvpx" or "MediaFoundationVideoEncodeAccelerator" */
  implementation: string | null;
  /** a hardware encoder or decoder: true or false when it can be told, else null */
  hardware: boolean | null;
  /** sent only: what is holding the picture back, if anything */
  limitation: QualityLimitation | null;
  /** received only: percent of packets lost since the last reading */
  packetLoss: number | null;
}

export interface StatsReading {
  stats: StreamStats;
  sample: StatsSample;
}

/** an RTCStatsReport, or anything else shaped like one (a Map, in tests) */
export interface StatsReportLike {
  values(): Iterable<any>;
  get(id: string): any;
}

export const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** software encoders and decoders the browser names; anything else it names is taken for hardware */
const SOFTWARE = /libvpx|libaom|openh264|dav1d|ffmpeg|libyuv|fallback/i;

/** whether an encoder or decoder is hardware, from the browser's flag or, failing that, its name */
function isHardware(powerEfficient: unknown, implementation: string | null): boolean | null {
  if (typeof powerEfficient === "boolean") return powerEfficient;
  if (!implementation || implementation === "unknown") return null;
  return !SOFTWARE.test(implementation);
}

const codecName = (report: StatsReportLike, codecId: unknown): string | null => {
  const mimeType = typeof codecId === "string" ? report.get(codecId)?.mimeType : null;
  return typeof mimeType === "string" ? mimeType.replace(/^(video|audio)\//i, "").toUpperCase() : null;
};

/** per second, between two counter readings; null across a reset or with no time between them */
export function rate(now: number, before: number | null | undefined, seconds: number): number | null {
  if (before == null || seconds <= 0 || now < before) return null;
  return (now - before) / seconds;
}

const limitationOf = (reason: unknown): QualityLimitation | null =>
  reason === "cpu" || reason === "bandwidth" || reason === "other" ? reason : null;

/**
 * What a local share is sending. With simulcast there is a stream for each
 * layer: the size, frame rate and encoder shown are the largest layer's still
 * sending, and the bitrate is every layer's together, as that is what goes up.
 */
export function readOutboundStream(
  report: StatsReportLike,
  previous: StatsSample | null,
  kind: StreamKind = "video",
): StatsReading | null {
  const layers = [...report.values()].filter((stat) => stat?.type === "outbound-rtp" && stat.kind === kind);
  if (!layers.length) return null;
  const sending = layers.filter((stat) => stat.active !== false);
  const top = (sending.length ? sending : layers).reduce((best, stat) =>
    (number(stat.frameWidth) ?? 0) > (number(best.frameWidth) ?? 0) ? stat : best,
  );
  const timestamp = number(top.timestamp) ?? 0;
  const bytes = layers.reduce((sum, stat) => sum + (number(stat.bytesSent) ?? 0), 0);
  const frames = number(top.framesSent);
  const layer = typeof top.id === "string" ? top.id : null;
  const seconds = previous ? (timestamp - previous.timestamp) / 1000 : 0;
  const bytesRate = rate(bytes, previous?.bytes, seconds);
  const implementation = typeof top.encoderImplementation === "string" ? top.encoderImplementation : null;
  return {
    stats: {
      fps:
        number(top.framesPerSecond) ??
        (frames !== null && previous && previous.layer === layer ? rate(frames, previous.frames, seconds) : null),
      bitrate: bytesRate === null ? null : bytesRate * 8,
      width: number(top.frameWidth),
      height: number(top.frameHeight),
      codec: codecName(report, top.codecId),
      implementation,
      hardware: isHardware(top.powerEfficientEncoder, implementation),
      limitation: limitationOf(top.qualityLimitationReason),
      packetLoss: null,
    },
    sample: { timestamp, bytes, frames, layer, packetsLost: null, packetsReceived: null },
  };
}

/** What a viewer is receiving of a share. */
export function readInboundStream(
  report: StatsReportLike,
  previous: StatsSample | null,
  kind: StreamKind = "video",
): StatsReading | null {
  const stream = [...report.values()].find((stat) => stat?.type === "inbound-rtp" && stat.kind === kind);
  if (!stream) return null;
  const timestamp = number(stream.timestamp) ?? 0;
  const bytes = number(stream.bytesReceived) ?? 0;
  const frames = number(stream.framesDecoded);
  const layer = typeof stream.id === "string" ? stream.id : null;
  const packetsLost = number(stream.packetsLost);
  const packetsReceived = number(stream.packetsReceived);
  const seconds = previous ? (timestamp - previous.timestamp) / 1000 : 0;
  const bytesRate = rate(bytes, previous?.bytes, seconds);

  let packetLoss: number | null = null;
  if (previous && packetsLost !== null && packetsReceived !== null) {
    const lost = packetsLost - (previous.packetsLost ?? packetsLost);
    const received = packetsReceived - (previous.packetsReceived ?? packetsReceived);
    if (lost >= 0 && received >= 0) packetLoss = lost + received > 0 ? (lost / (lost + received)) * 100 : 0;
  }

  const implementation = typeof stream.decoderImplementation === "string" ? stream.decoderImplementation : null;
  return {
    stats: {
      fps:
        number(stream.framesPerSecond) ??
        (frames !== null && previous && previous.layer === layer ? rate(frames, previous.frames, seconds) : null),
      bitrate: bytesRate === null ? null : bytesRate * 8,
      width: number(stream.frameWidth),
      height: number(stream.frameHeight),
      codec: codecName(report, stream.codecId),
      implementation,
      hardware: isHardware(stream.powerEfficientDecoder, implementation),
      limitation: null,
      packetLoss,
    },
    sample: { timestamp, bytes, frames, layer, packetsLost, packetsReceived },
  };
}

/** "6.2 Mb/s", "850 kb/s" */
export function formatBitrate(bitsPerSecond: number): string {
  if (bitsPerSecond >= 1_000_000) return `${(bitsPerSecond / 1_000_000).toFixed(1)} Mb/s`;
  return `${Math.round(bitsPerSecond / 1_000)} kb/s`;
}

/** what is worth flagging: the browser cutting the picture back for want of processor or bandwidth */
export const isHeldBack = (stats: StreamStats): boolean =>
  stats.limitation === "cpu" || stats.limitation === "bandwidth";
