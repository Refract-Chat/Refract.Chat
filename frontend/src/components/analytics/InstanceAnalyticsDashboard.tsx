import { Children, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import {
  api,
  isApiErrorResponse,
  type AnalyticsRange,
  type AnalyticsWindow,
  type AnalyticsWidget,
  type IAnalyticsDashboard,
  type IAnalyticsPoint,
  type IAnalyticsPreferences,
  type IAnalyticsSettings,
} from "@refract-chat/sdk";
import { useAuth } from "../../contexts/AuthContext";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import {
  AnalyticsPanel,
  DistributionBars,
  EmptyMetric,
  TimeSeriesChart,
  formatBytes,
  formatNumber,
} from "./AnalyticsCharts";
import { CollectionControls, DashboardControls, WIDGET_LABELS, WindowControls } from "./AnalyticsControls";
import { AnalyticsBodySkeleton, AnalyticsControlsSkeleton } from "./AnalyticsSkeleton";
import { FavouriteShape } from "./FavouriteShape";

const errorMessage = (error: unknown) =>
  isApiErrorResponse(error) && error.message
    ? error.message
    : error instanceof Error
      ? error.message
      : "The analytics request failed. Please try again.";
const metric = (value: number | null | undefined, unit = "") =>
  value == null ? "Unavailable" : `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}${unit}`;
const dateTime = (value: string | null) => (value ? new Date(value).toLocaleString() : "Awaiting first sample");

function sum(
  points: IAnalyticsPoint[],
  key: "messages" | "registrations" | "uploads" | "reactions" | "requests" | "errors",
) {
  const values = points.map((point) => point[key]).filter((value): value is number => value !== null);
  return values.length ? values.reduce((total, value) => total + value, 0) : null;
}

function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${days ? `${days}d ` : ""}${hours}h ${minutes}m`;
}

export function InstanceAnalyticsDashboard() {
  const { instanceRole } = useAuth();
  const [dashboard, setDashboard] = useState<IAnalyticsDashboard | null>(null);
  const [preferences, setPreferences] = useState<IAnalyticsPreferences | null>(null);
  const [settings, setSettings] = useState<IAnalyticsSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  // a window of its own, typed in or dragged across a chart; not saved, so a reload is back on the preset
  const [zoom, setZoom] = useState<AnalyticsWindow | null>(null);
  const requestId = useRef(0);
  const preferencesRef = useRef<IAnalyticsPreferences | null>(null);
  const mounted = useRef(false);

  const refresh = useCallback(async (window?: AnalyticsRange | AnalyticsWindow) => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const { dashboard: next } = await api.admin.getAnalytics(window);
      if (!mounted.current || id !== requestId.current) return;
      setDashboard(next);
      setSettings((current) =>
        current &&
        Object.keys(next.settings).every(
          (key) => current[key as keyof IAnalyticsSettings] === next.settings[key as keyof IAnalyticsSettings],
        )
          ? current
          : next.settings,
      );
      if (!preferencesRef.current) {
        preferencesRef.current = next.preferences;
        setPreferences(next.preferences);
      }
    } catch (err) {
      if (mounted.current && id === requestId.current) setError(errorMessage(err));
    } finally {
      if (mounted.current && id === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (instanceRole === "ADMIN") void refresh();
    return () => {
      mounted.current = false;
      requestId.current++;
    };
  }, [instanceRole, refresh]);

  // a zoomed window is a fixed stretch of history, so only a preset follows the clock
  useEffect(() => {
    if (instanceRole !== "ADMIN" || !preferences?.autoRefresh || zoom) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh(preferences.range);
    }, 60000);
    return () => window.clearInterval(timer);
  }, [instanceRole, preferences?.autoRefresh, preferences?.range, zoom, refresh]);

  const showWindow = (next: AnalyticsWindow | null) => {
    setZoom(next);
    void refresh(next ?? preferences?.range);
  };

  const savePreferences = async (update: Partial<IAnalyticsPreferences>) => {
    if (savingPreferences) return;
    setSavingPreferences(true);
    setSaveError(null);
    setSavedMessage(null);
    try {
      const { preferences: next } = await api.admin.updateAnalyticsPreferences(update);
      if (!mounted.current) return;
      preferencesRef.current = next;
      setPreferences(next);
      setSavedMessage("Your dashboard preferences are saved.");
      if (update.range) {
        setZoom(null);
        await refresh(next.range);
      }
    } catch (err) {
      if (mounted.current) setSaveError(errorMessage(err));
    } finally {
      if (mounted.current) setSavingPreferences(false);
    }
  };

  const saveSettings = async (update: IAnalyticsSettings) => {
    setSavingSettings(true);
    setSaveError(null);
    setSavedMessage(null);
    try {
      const { settings: next } = await api.admin.updateAnalyticsSettings(update);
      if (!mounted.current) return false;
      setSettings(next);
      setSavedMessage("Instance collection settings are saved.");
      await refresh(zoom ?? preferencesRef.current?.range);
      return true;
    } catch (err) {
      if (mounted.current) setSaveError(errorMessage(err));
      return false;
    } finally {
      if (mounted.current) setSavingSettings(false);
    }
  };

  if (instanceRole !== "ADMIN")
    return (
      <p role="status" className="text-sm text-foreground/60">
        Only instance administrators can view analytics.
      </p>
    );

  return (
    <div className="space-y-5 pb-4" aria-busy={loading}>
      <header className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold tracking-tight text-foreground">Analytics</h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-foreground/55">
              {settings && (
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${settings.enabled ? "bg-emerald-400" : "bg-amber-400"}`}
                  />
                  {settings.enabled ? "Collection enabled" : "Collection paused"}
                </span>
              )}
              {dashboard && <span>· latest sample {dateTime(dashboard.latestSampleAt)}</span>}
            </p>
          </div>
          {preferences && (
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 text-xs text-foreground/60" htmlFor="analytics-auto-refresh">
                <Switch
                  id="analytics-auto-refresh"
                  checked={preferences.autoRefresh}
                  disabled={savingPreferences}
                  onCheckedChange={(autoRefresh) => void savePreferences({ autoRefresh })}
                />
                {zoom && preferences.autoRefresh ? "Auto refresh · paused while zoomed" : "Auto refresh · 60s"}
              </label>
              <Button
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => void refresh(zoom ?? preferences.range)}>
                <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
                Refresh
              </Button>
            </div>
          )}
        </div>
        <div className="border-y border-foreground/10 py-3">
          {preferences ? (
            <WindowControls
              range={preferences.range}
              zoom={zoom}
              shown={
                dashboard
                  ? {
                      start: Date.parse(dashboard.start),
                      end: Date.parse(dashboard.end),
                      bucketMinutes: dashboard.bucketMinutes,
                    }
                  : null
              }
              saving={savingPreferences}
              onPreset={(range) => void savePreferences({ range })}
              onWindow={showWindow}
            />
          ) : (
            loading && <AnalyticsControlsSkeleton />
          )}
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <div>
            <p className="font-medium">Could not refresh analytics</p>
            <p className="mt-1 text-foreground/60">{error}</p>
            {dashboard && (
              <p className="mt-1 text-xs text-foreground/50">
                Showing the last successful snapshot from {dateTime(dashboard.generatedAt)}.
              </p>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void refresh(zoom ?? preferences?.range)}>
            Retry
          </Button>
        </div>
      )}
      {saveError && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
          Could not save changes: {saveError}
        </p>
      )}
      {savedMessage && (
        <p role="status" className="text-xs text-foreground/55">
          {savedMessage}
        </p>
      )}
      {!dashboard && loading && <AnalyticsBodySkeleton />}
      {dashboard && preferences && settings && (
        <>
          {!settings.enabled && (
            <p className="rounded-lg border border-amber-400/20 bg-amber-400/5 p-4 text-sm text-foreground/70">
              Historical collection is paused. Retained history and current inventory remain available. Enable
              collection below to resume new samples.
            </p>
          )}
          {dashboard.collectionStartedAt === null && (
            <p role="status" className="rounded-lg border border-foreground/10 p-4 text-sm text-foreground/60">
              Your history starts here. The first sample will appear after collection runs; current inventory is
              available now.
            </p>
          )}
          {/* the last snapshot stays readable, dimmed, while another window loads */}
          <div className={`space-y-5 transition-opacity ${loading ? "pointer-events-none opacity-60" : ""}`}>
            <DashboardData
              dashboard={dashboard}
              preferences={preferences}
              onZoom={(from, to) =>
                showWindow({ start: Date.parse(from), end: Date.parse(to) + dashboard.bucketMinutes * 60_000 })
              }
            />
          </div>
          <DashboardControls
            preferences={preferences}
            saving={savingPreferences}
            onChange={(update) => void savePreferences(update)}
          />
          <CollectionControls settings={settings} saving={savingSettings} onSave={saveSettings} />
          <footer className="flex flex-wrap justify-between gap-2 px-1 text-[11px] leading-relaxed text-foreground/40">
            <span>
              Updated {dateTime(dashboard.generatedAt)} · {settings.retentionDays}-day retention
            </span>
            <span>Latest sample: {dateTime(dashboard.latestSampleAt)}</span>
            <span className="w-full">
              History begins{" "}
              {dashboard.collectionStartedAt
                ? dateTime(dashboard.collectionStartedAt)
                : "with the first collected sample"}
              . Gaps represent unavailable samples. Inventory breakdowns are current snapshots; time windows apply to
              telemetry and connection regions.
            </span>
          </footer>
        </>
      )}
    </div>
  );
}

function DashboardData({
  dashboard,
  preferences,
  onZoom,
}: {
  dashboard: IAnalyticsDashboard;
  preferences: IAnalyticsPreferences;
  onZoom: (from: string, to: string) => void;
}) {
  const { series, totals, breakdowns } = dashboard;
  // a process that hasn't reported for five minutes has restarted or gone; only the live ones are worth reading
  const activeNodes = dashboard.nodes.filter((node) => Date.now() - Date.parse(node.sampledAt) <= 5 * 60_000);
  const staleNodes = dashboard.nodes.length - activeNodes.length;
  const visible = (widget: AnalyticsWidget) => preferences.widgets.includes(widget);
  const last = [...series].reverse().find((point) => point.samples > 0);
  const periodMessages = sum(series, "messages");
  const periodReactions = sum(series, "reactions");
  const periodRequests = sum(series, "requests");
  const periodErrors = sum(series, "errors");
  const cards = [
    {
      label: "Registered users",
      value: formatNumber(totals.users),
      detail: `${formatNumber(totals.pendingApprovals)} pending approval`,
    },
    {
      label: "Messages in window",
      value: formatNumber(periodMessages),
      detail: `${formatNumber(totals.messages)} currently stored`,
    },
    {
      label: "Online accounts*",
      value: metric(last?.onlineUsers),
      detail: "Latest bucket · accounts may repeat across processes",
    },
    {
      label: "Round-trip ping",
      value: metric(last?.pingMs, " ms"),
      detail: "Latest bucket · sampled client round trips",
    },
    {
      label: "Communities",
      value: formatNumber(totals.servers),
      detail: `${formatNumber(totals.channels)} channels across the instance`,
    },
    {
      label: "Media library size",
      value: formatBytes(totals.mediaBytes),
      detail: `${formatNumber(totals.mediaFiles)} files · recorded file sizes`,
    },
  ];
  const chart = (
    metrics: { key: keyof IAnalyticsPoint; label: string }[],
    description: string,
    unit?: string,
    formatValue?: (value: number) => string,
  ) => (
    <TimeSeriesChart
      data={series}
      series={metrics}
      style={preferences.chartStyle}
      spanMs={Date.parse(dashboard.end) - Date.parse(dashboard.start)}
      description={description}
      unit={unit}
      formatValue={formatValue}
      onZoom={onZoom}
    />
  );
  return (
    <>
      {/* the headline figures, as one strip of facts rather than a card each */}
      <dl
        className={`grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-foreground/10 bg-foreground/10 sm:grid-cols-3 ${visible("avatars") ? "xl:grid-cols-7" : "xl:grid-cols-6"}`}>
        {cards.map(({ label, value, detail }) => (
          <div key={label} className="min-w-0 bg-background p-3">
            <dt className="truncate text-xs text-foreground/55">{label}</dt>
            <dd className="mt-1 truncate text-xl font-semibold tracking-tight tabular-nums text-foreground">{value}</dd>
            <dd className="mt-1 text-[11px] leading-snug text-foreground/45">{detail}</dd>
          </div>
        ))}
        {visible("avatars") && (
          // the seventh cell spans the row it starts, so no empty tile is left beside it
          <FavouriteShape
            items={breakdowns.avatarShapes}
            collecting={dashboard.settings.profiles}
            className="col-span-2 sm:col-span-3 xl:col-span-1"
          />
        )}
      </dl>
      {preferences.widgets.length === 0 && (
        <EmptyMetric>All visuals are hidden. Open “Customize your dashboard” to bring them back.</EmptyMetric>
      )}
      <PanelGroup title="Activity & traffic">
        {visible("activity") && (
          <AnalyticsPanel title={WIDGET_LABELS.activity} description="Events recorded in each time bucket">
            {chart(
              [
                { key: "messages", label: "Messages" },
                { key: "reactions", label: "Reactions" },
                { key: "uploads", label: "Uploads" },
                { key: "registrations", label: "Registrations" },
              ],
              "Messages, reactions, uploads and registrations over time",
            )}
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-foreground/10 pt-3 text-xs text-foreground/50">
              <span>{formatNumber(periodReactions)} reactions</span>
              <span>{formatNumber(sum(series, "uploads"))} uploads</span>
              <span>{formatNumber(sum(series, "registrations"))} registrations</span>
            </div>
          </AnalyticsPanel>
        )}
        {visible("requests") && (
          <AnalyticsPanel
            title={WIDGET_LABELS.requests}
            description="All HTTP requests, including health checks and static files, in each time bucket">
            {chart(
              [
                { key: "requests", label: "Requests" },
                { key: "errors", label: "Errors" },
              ],
              "HTTP request and error counts over time",
            )}
            <p className="mt-3 border-t border-foreground/10 pt-3 text-xs text-foreground/50">
              {formatNumber(periodRequests)} requests · {formatNumber(periodErrors)} errors ·{" "}
              {periodRequests !== null && periodRequests > 0 && periodErrors !== null
                ? metric((periodErrors / periodRequests) * 100, "%")
                : "Unavailable"}{" "}
              error rate
            </p>
          </AnalyticsPanel>
        )}
      </PanelGroup>
      <PanelGroup title="Connections & latency">
        {visible("connections") && (
          <AnalyticsPanel
            title={WIDGET_LABELS.connections}
            description="Presence totals across reporting processes, averaged per bucket. Accounts connected to several processes can be counted more than once.">
            {chart(
              [
                { key: "onlineUsers", label: "Online accounts*" },
                { key: "activeSockets", label: "Active sockets" },
                { key: "connections", label: "Connections" },
                { key: "disconnections", label: "Disconnects" },
              ],
              "Connections, disconnections, online accounts and sockets over time",
            )}
          </AnalyticsPanel>
        )}
        {visible("latency") && (
          <AnalyticsPanel
            title={WIDGET_LABELS.latency}
            description="Sampled client round trips, HTTP response time and event-loop delay">
            {chart(
              [
                { key: "pingMs", label: "Mean ping" },
                { key: "pingMaxMs", label: "Max ping" },
                { key: "requestLatencyMs", label: "HTTP response" },
                { key: "eventLoopDelayMs", label: "Event loop" },
                { key: "eventLoopDelayMaxMs", label: "Event loop max" },
              ],
              "Ping and response latency over time in milliseconds",
              " ms",
            )}
          </AnalyticsPanel>
        )}
      </PanelGroup>
      <PanelGroup title="Calls & cache">
        {visible("calls") && (
          <AnalyticsPanel
            title={WIDGET_LABELS.calls}
            description="Calls in progress and who is in them, as the voice server reports, averaged per bucket">
            {chart(
              [
                { key: "calls", label: "Calls" },
                { key: "callParticipants", label: "People in calls" },
                { key: "callCameras", label: "Cameras" },
                { key: "callScreens", label: "Screen shares" },
              ],
              "Calls, people in calls, cameras and screen shares over time",
            )}
          </AnalyticsPanel>
        )}
        {visible("redis") && (
          <AnalyticsPanel
            title={WIDGET_LABELS.redis}
            description="The Redis server behind presence, calls, caches and rate limits">
            <dl className="mb-4 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
              {[
                ["Memory", formatBytes(last?.redisMemoryBytes)],
                ["Hit rate", metric(last?.redisHitRatePercent, "%")],
                ["Clients", formatNumber(last?.redisClients)],
                ["Keys", formatNumber(last?.redisKeys)],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-foreground/45">{label}</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-foreground/85">{value}</dd>
                </div>
              ))}
            </dl>
            {chart([{ key: "redisOpsPerSec", label: "Commands / s" }], "Redis commands per second over time")}
          </AnalyticsPanel>
        )}
      </PanelGroup>
      <PanelGroup title="Server">
        {visible("cpu") && (
          <AnalyticsPanel
            title={WIDGET_LABELS.cpu}
            description="Process CPU uses one core = 100%; host CPU spans all cores. Averaged per reporting process.">
            {chart(
              [
                { key: "processCpuPercent", label: "Process CPU" },
                { key: "hostCpuPercent", label: "Host CPU" },
              ],
              "Process and host CPU utilization over time",
              "%",
            )}
          </AnalyticsPanel>
        )}
        {visible("memory") && (
          <AnalyticsPanel
            title={WIDGET_LABELS.memory}
            description="Resident process memory, JavaScript heap and host RAM. Averaged per reporting process.">
            {chart(
              [
                { key: "processMemoryBytes", label: "Process RSS" },
                { key: "heapUsedBytes", label: "JS heap" },
                { key: "hostMemoryUsedBytes", label: "Host used" },
                { key: "hostMemoryTotalBytes", label: "Host total" },
                { key: "redisMemoryBytes", label: "Redis" },
              ],
              "Process and host memory usage over time in bytes",
              undefined,
              formatBytes,
            )}
          </AnalyticsPanel>
        )}
      </PanelGroup>
      <PanelGroup title="Inventory">
        {visible("regions") && (
          <AnalyticsPanel
            title={WIDGET_LABELS.regions}
            description="Connection samples by client-reported timezone region in this window. Not verified locations or unique people.">
            <DistributionBars
              items={breakdowns.regions}
              empty="No region samples yet. Region collection must be enabled, and clients must report a timezone."
            />
          </AnalyticsPanel>
        )}
        {visible("channels") && (
          <AnalyticsPanel title={WIDGET_LABELS.channels} description="Current channel inventory by type">
            <DistributionBars items={breakdowns.channelTypes} />
          </AnalyticsPanel>
        )}
        {visible("media") && (
          <AnalyticsPanel title={WIDGET_LABELS.media} description="Current file counts by media category">
            <DistributionBars items={breakdowns.mediaTypes} />
          </AnalyticsPanel>
        )}
        {visible("roles") && (
          <AnalyticsPanel title={WIDGET_LABELS.roles} description="Current accounts by instance role">
            <DistributionBars items={breakdowns.instanceRoles} />
          </AnalyticsPanel>
        )}
      </PanelGroup>
      <PanelGroup title="Processes">
        {visible("server") && (
          <AnalyticsPanel
            title={WIDGET_LABELS.server}
            description={`Processes that reported in the last five minutes${staleNodes ? `; ${staleNodes} more stopped reporting in this window (a restart, or a worker gone)` : ""}. Host metrics describe the environment visible to Node.js.`}
            className="xl:col-span-2">
            {activeNodes.length === 0 ? (
              <EmptyMetric>
                {dashboard.nodes.length
                  ? "No process has reported in the last five minutes."
                  : "No server samples available. Enable server performance collection to see reporting processes."}
              </EmptyMetric>
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                {activeNodes.map((node) => (
                  <div key={node.nodeId} className="rounded-lg border border-foreground/10 p-4">
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                      <h4 className="break-all font-mono text-xs text-foreground/80">{node.nodeId}</h4>
                      <span className="text-[10px] text-foreground/45">
                        {"Sampled "}
                        {dateTime(node.sampledAt)}
                      </span>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                      {[
                        ["Platform", `${node.platform} · ${node.arch}`],
                        ["Runtime", `Node ${node.nodeVersion}`],
                        ["CPU cores", formatNumber(node.cpuCount)],
                        ["Process uptime", uptime(node.uptimeSeconds)],
                        ["Process CPU (one core)", metric(node.processCpuPercent, "%")],
                        ["Host CPU", metric(node.hostCpuPercent, "%")],
                        ["Process RSS", formatBytes(node.processMemoryBytes)],
                        ["JS heap used", formatBytes(node.heapUsedBytes)],
                        [
                          "Host RAM used / total",
                          `${formatBytes(node.hostMemoryUsedBytes)} / ${formatBytes(node.hostMemoryTotalBytes)}`,
                        ],
                        ["Event-loop delay", metric(node.eventLoopDelayMs, " ms")],
                        ["Longest event-loop stall", metric(node.eventLoopDelayMaxMs, " ms")],
                      ].map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-foreground/45">{label}</dt>
                          <dd className="mt-1 break-words font-medium tabular-nums text-foreground/85">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
            )}
          </AnalyticsPanel>
        )}
      </PanelGroup>
    </>
  );
}

/** A titled set of panels, set off by a hairline; nothing at all when every panel in it is hidden. */
function PanelGroup({ title, children }: { title: string; children: ReactNode }) {
  if (!Children.toArray(children).length) return null;
  return (
    <section aria-label={title} className="space-y-3">
      <h3 className="border-b border-foreground/10 pb-2 text-sm font-semibold tracking-tight text-foreground">
        {title}
      </h3>
      <div className="grid items-start gap-4 xl:grid-cols-2">{children}</div>
    </section>
  );
}
