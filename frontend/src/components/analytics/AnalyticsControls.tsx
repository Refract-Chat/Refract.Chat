import { useEffect, useRef, useState } from "react";
import { Database, RotateCcw, SlidersHorizontal, ZoomOut } from "lucide-react";
import {
  ANALYTICS_RANGES,
  ANALYTICS_WIDGETS,
  type AnalyticsRange,
  type AnalyticsWindow,
  type AnalyticsWidget,
  type IAnalyticsPreferences,
  type IAnalyticsSettings,
} from "@refract-chat/sdk";
import { Button } from "../ui/button";
import { Segmented } from "../ui/segmented";
import { Switch } from "../ui/switch";
import { dateInputLang } from "../../lib/systemDateFormat";

export const WIDGET_LABELS: Record<AnalyticsWidget, string> = {
  activity: "Community activity",
  connections: "Connections & presence",
  latency: "Latency & responsiveness",
  requests: "HTTP traffic",
  cpu: "CPU usage",
  memory: "Memory usage",
  regions: "Connection regions",
  avatars: "Profile icon shapes",
  channels: "Channel types",
  media: "Media library",
  roles: "Instance roles",
  server: "Server details",
  calls: "Calls",
  redis: "Redis",
};

const SELECT_CLASS =
  "rounded-lg border border-foreground/15 bg-popover px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
export { SELECT_CLASS };
// sized to sit in a row with the window buttons
const DATE_CLASS =
  "rounded-md border border-foreground/15 bg-popover px-2 py-1 text-xs text-foreground tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export const RANGE_LABELS: Record<AnalyticsRange, string> = {
  "30m": "Last 30 minutes",
  "1h": "Last hour",
  "6h": "Last 6 hours",
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
};

// a datetime-local input's value is local time without a zone
const toInput = (ms: number) => {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const windowText = (start: number, end: number) => {
  const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
  const first = new Date(start).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const last = new Date(end).toLocaleString(
    undefined,
    sameDay ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" },
  );
  return `${first} – ${last}`;
};

/**
 * Which stretch of history the charts show: a saved preset, or a window of
 * its own (typed in, or dragged across a chart) that lasts until reset.
 */
export function WindowControls({
  range,
  zoom,
  shown,
  saving,
  onPreset,
  onWindow,
}: {
  range: AnalyticsRange;
  zoom: AnalyticsWindow | null;
  /** what the charts show now, with its bucket size */
  shown: (AnalyticsWindow & { bucketMinutes: number }) | null;
  saving: boolean;
  onPreset: (range: AnalyticsRange) => void;
  onWindow: (window: AnalyticsWindow | null) => void;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  useEffect(() => {
    if (!zoom) return;
    setFrom(toInput(zoom.start));
    setTo(toInput(zoom.end));
  }, [zoom]);
  const typed = { start: new Date(from).getTime(), end: new Date(to).getTime() };
  const valid = Number.isFinite(typed.start) && Number.isFinite(typed.end) && typed.start < typed.end;
  const zoomOut = () => {
    if (!shown) return;
    const span = shown.end - shown.start;
    const end = Math.min(Date.now(), shown.end + span / 2);
    onWindow({ start: end - span * 2, end });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented<AnalyticsRange | "custom">
        label="Time window"
        value={zoom ? "custom" : range}
        disabled={saving}
        onChange={(value) => {
          if (value !== "custom") onPreset(value);
          else if (shown) onWindow({ start: shown.start, end: shown.end });
        }}
        options={[
          ...ANALYTICS_RANGES.map((option) => ({ value: option, label: option, title: RANGE_LABELS[option] })),
          { value: "custom" as const, label: "Custom", title: "A window of your own" },
        ]}
      />
      {/* icons beside the window buttons, so they never take a line of their own */}
      {shown && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="px-2"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={zoomOut}>
          <ZoomOut size={15} />
        </Button>
      )}
      {zoom && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="px-2"
          title={`Reset to ${RANGE_LABELS[range].toLowerCase()}`}
          aria-label={`Reset to ${RANGE_LABELS[range].toLowerCase()}`}
          onClick={() => onWindow(null)}>
          <RotateCcw size={15} />
        </Button>
      )}
      {zoom && (
        <form
          className="flex flex-wrap items-center gap-2 text-xs text-foreground/55"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) onWindow(typed);
          }}>
          <label className="flex items-center gap-2">
            From
            <input
              type="datetime-local"
              lang={dateInputLang}
              className={DATE_CLASS}
              value={from}
              max={to || undefined}
              onChange={(event) => setFrom(event.target.value)}
            />
          </label>
          <label className="flex items-center gap-2">
            To
            <input
              type="datetime-local"
              lang={dateInputLang}
              className={DATE_CLASS}
              value={to}
              min={from || undefined}
              onChange={(event) => setTo(event.target.value)}
            />
          </label>
          <Button type="submit" size="sm" variant="outline" disabled={!valid}>
            Apply
          </Button>
        </form>
      )}
      {shown && (
        <p className="w-full text-[11px] text-foreground/45" aria-live="polite">
          Showing {windowText(shown.start, shown.end)} · {shown.bucketMinutes}-minute buckets · drag across a chart to
          zoom in
        </p>
      )}
    </div>
  );
}

export function DashboardControls({
  preferences,
  saving,
  onChange,
}: {
  preferences: IAnalyticsPreferences;
  saving: boolean;
  onChange: (next: Partial<IAnalyticsPreferences>) => void;
}) {
  return (
    <details className="rounded-lg border border-foreground/10">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium marker:text-foreground/40">
        <span className="ml-1 inline-flex items-center gap-2">
          <SlidersHorizontal size={15} />
          Customize your dashboard
        </span>
      </summary>
      <div className="space-y-5 border-t border-foreground/10 p-4">
        <p className="text-xs text-foreground/55">
          Saved to your admin account. Hiding a visual leaves instance data collection unchanged.
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-3 text-sm" htmlFor="analytics-chart-style">
            Chart style
            <select
              id="analytics-chart-style"
              className={SELECT_CLASS}
              value={preferences.chartStyle}
              disabled={saving}
              onChange={(event) => onChange({ chartStyle: event.target.value as "line" | "area" })}>
              <option value="area">Filled area</option>
              <option value="line">Clean lines</option>
            </select>
          </label>
          <Button
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => onChange({ widgets: [...ANALYTICS_WIDGETS] })}>
            Show all visuals
          </Button>
        </div>
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
          {ANALYTICS_WIDGETS.map((widget) => (
            <label
              key={widget}
              className="flex cursor-pointer items-center justify-between gap-3 text-sm text-foreground/75"
              htmlFor={`analytics-widget-${widget}`}>
              {WIDGET_LABELS[widget]}
              <Switch
                id={`analytics-widget-${widget}`}
                checked={preferences.widgets.includes(widget)}
                disabled={saving}
                onCheckedChange={(checked) =>
                  onChange({
                    widgets: checked
                      ? [...preferences.widgets, widget]
                      : preferences.widgets.filter((value) => value !== widget),
                  })
                }
              />
            </label>
          ))}
        </div>
      </div>
    </details>
  );
}

const COLLECTION_OPTIONS: { key: Exclude<keyof IAnalyticsSettings, "retentionDays">; label: string; detail: string }[] =
  [
    { key: "enabled", label: "Collect analytics", detail: "Master switch for historical telemetry on this instance." },
    {
      key: "activity",
      label: "Community activity & HTTP traffic",
      detail:
        "Message, registration, upload and reaction counts, plus HTTP requests, errors and response times. No message content.",
    },
    {
      key: "connections",
      label: "Connections & ping",
      detail: "Connection events, presence, sampled round-trip latency, and calls in progress.",
    },
    {
      key: "regions",
      label: "Coarse connection regions",
      detail: "Client-reported timezone regions, such as Europe. No IP geolocation.",
    },
    { key: "serverMetrics", label: "Server performance", detail: "CPU, memory, event-loop delay and Redis." },
    { key: "profiles", label: "Profile icon shapes", detail: "Aggregate distribution of current profile shapes." },
  ];

export function CollectionControls({
  settings,
  saving,
  onSave,
}: {
  settings: IAnalyticsSettings;
  saving: boolean;
  onSave: (settings: IAnalyticsSettings) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(settings);
  const previousSettings = useRef(settings);
  useEffect(() => {
    // Refreshes must not discard an administrator's unsaved collection changes.
    const previous = previousSettings.current;
    setDraft((current) =>
      Object.keys(previous).every(
        (key) => current[key as keyof IAnalyticsSettings] === previous[key as keyof IAnalyticsSettings],
      )
        ? settings
        : current,
    );
    previousSettings.current = settings;
  }, [settings]);
  const dirty = Object.keys(settings).some(
    (key) => draft[key as keyof IAnalyticsSettings] !== settings[key as keyof IAnalyticsSettings],
  );
  return (
    <details className="rounded-lg border border-foreground/10">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium marker:text-foreground/40">
        <span className="ml-1 inline-flex items-center gap-2">
          <Database size={15} />
          Instance data collection
        </span>
      </summary>
      <div className="space-y-5 border-t border-foreground/10 p-4">
        <p className="text-xs leading-relaxed text-foreground/55">
          These settings affect every admin. Current inventory is read from your database; history begins when
          collection starts. Disabling a category stops new samples. Existing history expires under the retention
          policy.
        </p>
        <div className="grid gap-5 md:grid-cols-2">
          {COLLECTION_OPTIONS.map(({ key, label, detail }) => (
            <div key={key} className="flex items-start justify-between gap-4">
              <label htmlFor={`analytics-collect-${key}`} className="cursor-pointer">
                <span className="text-sm text-foreground/85">{label}</span>
                <span className="mt-1 block text-xs leading-relaxed text-foreground/50">{detail}</span>
              </label>
              <Switch
                id={`analytics-collect-${key}`}
                checked={draft[key]}
                disabled={saving}
                onCheckedChange={(checked) => setDraft((current) => ({ ...current, [key]: checked }))}
              />
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-end justify-between gap-4 border-t border-foreground/10 pt-4">
          <label htmlFor="analytics-retention" className="space-y-2 text-sm">
            <span className="block">History retention</span>
            <select
              id="analytics-retention"
              className={SELECT_CLASS}
              value={draft.retentionDays}
              disabled={saving}
              onChange={(event) => setDraft((current) => ({ ...current, retentionDays: Number(event.target.value) }))}>
              {[7, 30, 90, 180, 365].map((days) => (
                <option key={days} value={days}>
                  {days} days
                </option>
              ))}
              {![7, 30, 90, 180, 365].includes(draft.retentionDays) && (
                <option value={draft.retentionDays}>{draft.retentionDays} days</option>
              )}
            </select>
            <span className="block text-xs text-foreground/50">
              Reducing retention removes older history during cleanup.
            </span>
          </label>
          <Button disabled={saving || !dirty} onClick={() => void onSave(draft)}>
            {saving ? "Saving collection settings…" : "Save collection settings"}
          </Button>
        </div>
      </div>
    </details>
  );
}
