import { useSyncExternalStore, type ReactNode } from "react";
import { Monitor, Mic, Video, Volume2, Waves } from "lucide-react";
import { Line, LineChart, ResponsiveContainer, Tooltip, YAxis } from "recharts";

import { useLivekit } from "../../contexts/LivekitContext";
import { useCallStats, type CallStream } from "../../hooks/useCallStats";
import { useDisplayName } from "../../hooks/useDisplayName";
import { useUserLookup } from "../../hooks/useUsers";
import {
  CALL_HISTORY_INTERVAL_MS,
  CALL_HISTORY_POINTS,
  callHistory,
  formatBytes,
  type CallHistoryPoint,
} from "../../lib/callStats";
import { formatBitrate } from "../../lib/streamStats";

const SOURCES: Record<string, { label: string; icon: typeof Mic }> = {
  microphone: { label: "Microphone", icon: Mic },
  camera: { label: "Camera", icon: Video },
  screen_share: { label: "Screen", icon: Monitor },
  screen_share_audio: { label: "Screen audio", icon: Volume2 },
};

const bitrate = (bits: number | null | undefined) => (bits == null ? null : formatBitrate(bits));
const milliseconds = (ms: number | null | undefined) => (ms == null ? null : `${ms} ms`);
/** the most stream rows the panel lists, so a big call doesn't make it scroll */
const MAX_STREAMS = 6;

interface Series {
  key: keyof CallHistoryPoint;
  label: string;
  color: string;
  /** so the lines differ by more than their colour */
  dashed?: boolean;
}

type ChartRow = Partial<CallHistoryPoint> & { secondsAgo: number };

const agoLabel = (seconds: number) =>
  seconds === 0 ? "Now" : seconds < 60 ? `${seconds}s ago` : `${Math.round(seconds / 60)}m ago`;

function Swatch({ color, dashed }: { color: string; dashed?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block w-2 border-t-2"
      style={{ borderColor: color, borderTopStyle: dashed ? "dashed" : "solid" }}
    />
  );
}

function History({
  title,
  series,
  points,
  format,
}: {
  title: string;
  series: Series[];
  points: readonly CallHistoryPoint[];
  format: (value: number) => string;
}) {
  const latest = points[points.length - 1];
  const hasLine = series.some(({ key }) => points.filter((point) => point[key] != null).length >= 2);
  // a full window of slots, so the line grows in from the right as the call goes on
  const rows: ChartRow[] = Array.from({ length: CALL_HISTORY_POINTS }, (_, index) => ({
    ...points[index - (CALL_HISTORY_POINTS - points.length)],
    secondsAgo: ((CALL_HISTORY_POINTS - 1 - index) * CALL_HISTORY_INTERVAL_MS) / 1000,
  }));

  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2 text-[10px] leading-4 tabular-nums">
        <span className="text-muted-foreground font-semibold">{title}</span>
        <span className="flex min-w-0 gap-2">
          {series.map((line) => (
            <span key={line.key} className="flex items-center gap-1 whitespace-nowrap">
              <Swatch color={line.color} dashed={line.dashed} />
              {series.length > 1 && <span className="text-muted-foreground">{line.label}</span>}
              {latest?.[line.key] != null ? format(latest[line.key]!) : "–"}
            </span>
          ))}
        </span>
      </div>
      <div className="h-8">
        {hasLine ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 3, right: 2, bottom: 2, left: 2 }}>
              <YAxis hide domain={[0, "auto"]} />
              <Tooltip
                cursor={{ stroke: "var(--border)" }}
                isAnimationActive={false}
                allowEscapeViewBox={{ x: false, y: true }}
                content={({ active, payload }) => {
                  const row = payload?.[0]?.payload as ChartRow | undefined;
                  if (!active || !row || series.every(({ key }) => row[key] == null)) return null;
                  return (
                    <div className="bg-popover rounded-md border px-2 py-1 text-[11px] tabular-nums shadow-md">
                      <div className="text-muted-foreground">{agoLabel(row.secondsAgo)}</div>
                      {series.map((line) => (
                        <div key={line.key} className="flex items-center gap-1.5 whitespace-nowrap">
                          <Swatch color={line.color} dashed={line.dashed} />
                          {series.length > 1 && <span className="text-muted-foreground">{line.label}</span>}
                          {row[line.key] != null ? format(row[line.key]!) : "–"}
                        </div>
                      ))}
                    </div>
                  );
                }}
              />
              {series.map((line) => (
                <Line
                  key={line.key}
                  dataKey={line.key}
                  name={line.label}
                  stroke={line.color}
                  strokeWidth={2}
                  strokeDasharray={line.dashed ? "4 3" : undefined}
                  dot={false}
                  activeDot={{ r: 3 }}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <p className="text-muted-foreground flex h-full items-center justify-center text-[10px]">Collecting…</p>
        )}
      </div>
    </div>
  );
}

function Group({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 ${className ?? ""}`}>
      <h3 className="text-muted-foreground mb-0.5 text-[10px] leading-4 font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** a figure, or nothing while there is no value for it */
function Row({ label, value }: { label: string; value: ReactNode }) {
  if (value == null || value === "") return null;
  return (
    <div className="flex justify-between gap-2 text-[11px] leading-4">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="min-w-0 truncate text-right tabular-nums" title={typeof value === "string" ? value : undefined}>
        {value}
      </span>
    </div>
  );
}

function streamFigures({ muted, subscribed, stats }: CallStream, withCodec: boolean): string {
  if (!subscribed) return "Not subscribed";
  if (muted) return "Muted";
  if (!stats) return "No data yet";
  const size = stats.width && stats.height ? `${stats.width}×${stats.height}` : null;
  const fps = stats.fps == null ? null : `${Math.round(stats.fps)} fps`;
  const loss = stats.packetLoss == null ? null : `${stats.packetLoss.toFixed(1)}% loss`;
  return (
    [withCodec && stats.codec, size, fps, bitrate(stats.bitrate), loss].filter(Boolean).join(" · ") || "No data yet"
  );
}

const TRAFFIC_SERIES: Series[] = [
  { key: "inBitrate", label: "In", color: "var(--chart-2)" },
  { key: "outBitrate", label: "Out", color: "var(--chart-1)", dashed: true },
];
const PING_SERIES: Series[] = [{ key: "pingMs", label: "Ping", color: "var(--chart-2)" }];

export function CallStatsPanel({ serverId }: { serverId?: number | null }) {
  const stats = useCallStats();
  const history = useSyncExternalStore(callHistory.subscribe, callHistory.get);
  const { serverUrl, connectionState } = useLivekit();
  const { getUserIdByGuid } = useUserLookup();
  const getDisplayName = useDisplayName();

  const streamOwner = (stream: CallStream) => {
    if (stream.local) return "You";
    const userId = getUserIdByGuid(stream.identity);
    return userId != null
      ? getDisplayName(userId, serverId ?? undefined, stream.participantName)
      : stream.participantName;
  };

  const streams = stats?.streams ?? [];
  const srtpCipher = stats?.transports.find(({ stats: transport }) => transport?.srtpCipher)?.stats?.srtpCipher;
  const transports = stats?.transports ?? [];

  return (
    <div className="space-y-2">
      <header className="flex items-center justify-between gap-3">
        <h2 className="text-xs font-semibold">Connection status</h2>
        <span className="text-muted-foreground text-[11px] capitalize">{connectionState}</span>
      </header>

      <div className="grid grid-cols-2 gap-3">
        <History title="Data" series={TRAFFIC_SERIES} points={history} format={formatBitrate} />
        <History title="Ping" series={PING_SERIES} points={history} format={(ms) => `${ms} ms`} />
      </div>

      <Group title="Server">
        <Row label="Address" value={serverUrl} />
        <div className="grid grid-cols-2 gap-x-3">
          <Row label="Region" value={stats?.region} />
          <Row label="Version" value={stats?.version} />
          <Row label="Node" value={stats?.nodeId} />
        </div>
      </Group>

      {stats && (
        <Group title="Encryption">
          <div className="grid grid-cols-2 gap-x-3">
            <Row label="End-to-end" value={stats.endToEndEncrypted ? "On" : "Off"} />
            {stats.endToEndEncrypted && streams.length > 0 && (
              <Row
                label="Streams"
                value={`${streams.filter((stream) => stream.encrypted).length} of ${streams.length}`}
              />
            )}
          </div>
          {/* WebRTC always encrypts this hop; not every browser names the cipher */}
          <Row label="To server" value={srtpCipher ?? "DTLS-SRTP"} />
        </Group>
      )}

      {transports.length > 0 && (
        <div className={`grid gap-3 ${transports.length > 1 ? "grid-cols-2" : ""}`}>
          {transports.map(({ name, stats: transport }) => (
            <Group key={name} title={name}>
              {transport ? (
                <>
                  <Row label="Ping" value={milliseconds(transport.roundTripMs)} />
                  <Row
                    label="Route"
                    value={[transport.relayed ? "Relay" : "Direct", transport.protocol?.toUpperCase()]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                  <Row label="Remote" value={transport.remoteAddress} />
                  <Row label="Out" value={bitrate(transport.sendBitrate)} />
                  <Row label="In" value={bitrate(transport.receiveBitrate)} />
                  <Row label="Max out" value={bitrate(transport.availableSendBitrate)} />
                  <Row label="Max in" value={bitrate(transport.availableReceiveBitrate)} />
                </>
              ) : (
                <p className="text-muted-foreground text-[11px] leading-4">Not connected yet</p>
              )}
            </Group>
          ))}
        </div>
      )}

      {streams.length > 0 && (
        <Group title="Streams">
          <ul>
            {streams.slice(0, MAX_STREAMS).map((stream) => {
              const source = SOURCES[stream.source] ?? { label: "Other", icon: Waves };
              const owner = streamOwner(stream);
              return (
                <li
                  key={stream.key}
                  className="flex items-center gap-1.5 text-[11px] leading-4"
                  title={`${owner} · ${source.label} · ${streamFigures(stream, true)}`}>
                  <source.icon size={11} className="text-muted-foreground shrink-0" aria-label={source.label} />
                  <span className="min-w-0 flex-1 truncate">{owner}</span>
                  <span className="text-muted-foreground shrink-0 tabular-nums">{streamFigures(stream, false)}</span>
                </li>
              );
            })}
          </ul>
          {streams.length > MAX_STREAMS && (
            <p className="text-muted-foreground text-[11px] leading-4">+{streams.length - MAX_STREAMS} more</p>
          )}
        </Group>
      )}

      {!!stats?.dataChannels.length && (
        <Group title="Data channels">
          <div className="grid grid-cols-2 gap-x-3">
            {stats.dataChannels.map((channel) => (
              <Row
                key={channel.label}
                label={channel.label.replace(/^_/, "")}
                value={`↑${formatBytes(channel.bytesSent)} ↓${formatBytes(channel.bytesReceived)}`}
              />
            ))}
          </div>
        </Group>
      )}
    </div>
  );
}
