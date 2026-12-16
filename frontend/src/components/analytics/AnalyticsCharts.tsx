import { useId, useState, type ReactNode } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export const CHART_COLORS = [1, 2, 3, 4, 5].map((index) => `var(--chart-${index})`);

export function formatNumber(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "Unavailable" : new Intl.NumberFormat().format(Math.round(value));
}

export function formatBytes(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "Unavailable";
  if (value === 0) return "0 B";
  const unit = Math.min(3, Math.max(0, Math.floor(Math.log(value) / Math.log(1024))));
  return `${(value / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${["B", "KiB", "MiB", "GiB"][unit]}`;
}

export function AnalyticsPanel({
  title,
  description,
  children,
  className = "",
  trailing,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  trailing?: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`min-w-0 rounded-lg border border-foreground/10 p-4 ${className}`}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h4 id={id} className="text-sm font-medium text-foreground">
            {title}
          </h4>
          {description && <p className="mt-1 text-xs leading-relaxed text-foreground/50">{description}</p>}
        </div>
        {trailing}
      </div>
      {children}
    </section>
  );
}

export function EmptyMetric({
  children = "No samples in this period. Data appears after collection starts.",
}: {
  children?: ReactNode;
}) {
  return (
    <p className="flex min-h-32 items-center justify-center rounded-lg border border-dashed border-foreground/10 px-6 py-8 text-center text-sm leading-relaxed text-foreground/50">
      {children}
    </p>
  );
}

const HOUR = 3_600_000;

/** an axis label as precise as the window needs: times within a day, dates beyond a week */
function axisLabel(spanMs: number) {
  const format: Intl.DateTimeFormatOptions =
    spanMs <= 26 * HOUR
      ? { hour: "2-digit", minute: "2-digit" }
      : spanMs <= 8 * 24 * HOUR
        ? { month: "short", day: "numeric", hour: "2-digit" }
        : { month: "short", day: "numeric" };
  return (value: string) => new Date(value).toLocaleString(undefined, format);
}

export function TimeSeriesChart<T extends { timestamp: string }>({
  data,
  series,
  style,
  spanMs,
  unit = "",
  formatValue,
  description,
  onZoom,
}: {
  data: T[];
  series: { key: keyof T & string; label: string }[];
  style: "area" | "line";
  /** how long the charted window is, for the axis labels */
  spanMs: number;
  unit?: string;
  formatValue?: (value: number) => string;
  description: string;
  /** the first and last bucket dragged across, in order */
  onZoom?: (from: string, to: string) => void;
}) {
  const id = useId().replace(/:/g, "");
  // the buckets a drag started and is now over
  const [drag, setDrag] = useState<{ from: string; to: string } | null>(null);
  if (!data.some((point) => series.some(({ key }) => typeof point[key] === "number"))) return <EmptyMetric />;
  const dateLabel = axisLabel(spanMs);
  const finishDrag = () => {
    if (drag && drag.from !== drag.to && onZoom) {
      const [from, to] = [drag.from, drag.to].sort((a, b) => Date.parse(a) - Date.parse(b));
      onZoom(from, to);
    }
    setDrag(null);
  };
  const valueLabel =
    formatValue ?? ((value: number) => `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}${unit}`);
  return (
    <div className="min-w-0">
      <div
        role="img"
        aria-label={description}
        className={`h-52 min-w-0 select-none text-xs ${onZoom ? "cursor-crosshair" : ""}`}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <ComposedChart
            data={data}
            margin={{ top: 6, right: 8, bottom: 0, left: 0 }}
            accessibilityLayer
            // hovering one chart shows the same moment on the others
            syncId="analytics"
            onMouseDown={(state) => {
              const label = state?.activeLabel;
              if (onZoom && label) setDrag({ from: String(label), to: String(label) });
            }}
            onMouseMove={(state) => {
              const label = state?.activeLabel;
              if (drag && label) setDrag({ ...drag, to: String(label) });
            }}
            onMouseUp={finishDrag}
            onMouseLeave={() => setDrag(null)}>
            <defs>
              {series.map(({ key }, index) => (
                <linearGradient key={key} id={`${id}-${key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={CHART_COLORS[index % 5]} stopOpacity={0.3} />
                  <stop offset="100%" stopColor={CHART_COLORS[index % 5]} stopOpacity={0.01} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid stroke="var(--border)" vertical={false} strokeDasharray="3 5" />
            <XAxis
              dataKey="timestamp"
              tickFormatter={dateLabel}
              minTickGap={32}
              tickLine={false}
              axisLine={false}
              tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
            />
            <YAxis
              width={formatValue ? 74 : 58}
              tickFormatter={valueLabel}
              tickLine={false}
              axisLine={false}
              tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
            />
            <Tooltip
              contentStyle={{
                background: "var(--popover)",
                border: "1px solid var(--border)",
                borderRadius: 12,
                color: "var(--foreground)",
              }}
              labelFormatter={(value) => new Date(String(value)).toLocaleString()}
              formatter={(value: number) => valueLabel(value)}
            />
            {series.map(({ key, label }, index) =>
              style === "area" ? (
                <Area
                  key={key}
                  name={label}
                  dataKey={key}
                  type="monotone"
                  stroke={CHART_COLORS[index % 5]}
                  strokeWidth={2}
                  fill={`url(#${id}-${key})`}
                  isAnimationActive={false}
                  connectNulls={false}
                />
              ) : (
                <Line
                  key={key}
                  name={label}
                  dataKey={key}
                  type="monotone"
                  stroke={CHART_COLORS[index % 5]}
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                  connectNulls={false}
                />
              ),
            )}
            {drag && drag.from !== drag.to && (
              <ReferenceArea
                x1={drag.from}
                x2={drag.to}
                fill="var(--chart-2)"
                fillOpacity={0.12}
                stroke="var(--chart-2)"
                strokeOpacity={0.4}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <SeriesKey data={data} series={series} format={valueLabel} />
    </div>
  );
}

/**
 * The chart's key, readable without hovering: each series' latest value in the
 * window and its highest.
 */
function SeriesKey<T>({
  data,
  series,
  format,
}: {
  data: T[];
  series: { key: keyof T & string; label: string }[];
  format: (value: number) => string;
}) {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[11px] text-foreground/55">
      {series.map(({ key, label }, index) => {
        const values = data
          .map((point) => point[key])
          .filter((value): value is T[typeof key] & number => typeof value === "number");
        if (!values.length) return null;
        return (
          <li key={key} className="flex items-center gap-1.5 tabular-nums">
            <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: CHART_COLORS[index % 5] }} />
            {label}
            <span className="font-medium text-foreground/85">{format(values[values.length - 1])}</span>
            {values.length > 1 && <span className="text-foreground/40">peak {format(Math.max(...values))}</span>}
          </li>
        );
      })}
    </ul>
  );
}

export function DistributionBars({
  items,
  empty,
  unit = "",
}: {
  items: { label: string; value: number }[];
  empty?: string;
  unit?: string;
}) {
  const values = items.filter((item) => item.value > 0).sort((a, b) => b.value - a.value);
  const total = values.reduce((sum, item) => sum + item.value, 0);
  const max = values[0]?.value ?? 0;
  if (!max) return <EmptyMetric>{empty ?? "No data available yet."}</EmptyMetric>;
  return (
    <ul className="space-y-4">
      {values.map((item, index) => (
        <li key={item.label}>
          <div className="mb-1.5 flex items-center justify-between gap-3 text-xs">
            <span className="min-w-0 truncate text-foreground/80" title={item.label}>
              {item.label}
            </span>
            <span className="shrink-0 font-mono tabular-nums text-foreground/60">
              {formatNumber(item.value)}
              {unit} <span className="text-foreground/35">· {Math.round((item.value / total) * 100)}%</span>
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-foreground/5" aria-hidden="true">
            <div
              className="h-full rounded-full"
              style={{ width: `${(item.value / max) * 100}%`, background: CHART_COLORS[index % 5] }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
