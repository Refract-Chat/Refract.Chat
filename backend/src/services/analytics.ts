import { Op, QueryTypes } from "sequelize";
import {
  ANALYTICS_RANGES,
  ANALYTICS_WIDGETS,
  AnalyticsWidget,
  AnalyticsRange,
  IAnalyticsCategory,
  IAnalyticsDashboard,
  IAnalyticsNode,
  IAnalyticsPoint,
  IAnalyticsPreferences,
  IAnalyticsSettings,
} from "@refract-chat/sdk";
import database from "../../models";

const { AnalyticsSample, AnalyticsSetting, AnalyticsDashboard, sequelize } = database;
const MINUTE = 60_000;
const DAY = 86_400_000;
const RANGE_HOURS: Record<AnalyticsRange, number> = {
  "30m": 0.5,
  "1h": 1,
  "6h": 6,
  "24h": 24,
  "7d": 168,
  "30d": 720,
  "90d": 2160,
};
// samples are taken each minute; a chart gets the finest buckets that keep it to MAX_POINTS
const BUCKET_MINUTES = [1, 5, 15, 30, 60, 120, 360, 720, 1440];
const MAX_POINTS = 360;
const MIN_WINDOW = 10 * MINUTE;
const bucketMinutesFor = (span: number) =>
  BUCKET_MINUTES.find((minutes) => span / (minutes * MINUTE) <= MAX_POINTS) ?? BUCKET_MINUTES.at(-1)!;
const DEFAULT_SETTINGS: IAnalyticsSettings = {
  enabled: true,
  activity: true,
  connections: true,
  regions: true,
  serverMetrics: true,
  profiles: true,
  retentionDays: 30,
};
// the widgets there were before saved layouts remembered which they knew of
const ORIGINAL_WIDGETS = [
  "activity",
  "connections",
  "latency",
  "requests",
  "cpu",
  "memory",
  "regions",
  "avatars",
  "channels",
  "media",
  "roles",
  "server",
];
const DEFAULT_PREFERENCES: IAnalyticsPreferences = {
  range: "24h",
  widgets: [...ANALYTICS_WIDGETS],
  chartStyle: "area",
  autoRefresh: true,
};
const SERVER_FIELDS = [
  "processCpuPercent",
  "hostCpuPercent",
  "processRssBytes",
  "processHeapUsedBytes",
  "processHeapTotalBytes",
  "hostMemoryUsedBytes",
  "hostMemoryTotalBytes",
  "uptimeSeconds",
  "eventLoopLagMs",
  "eventLoopLagMaxMs",
  "redisMemoryBytes",
  "redisClients",
  "redisOpsPerSec",
  "redisHitRatePercent",
  "redisKeys",
] as const;
const ACTIVITY_FIELDS = [
  "httpRequests",
  "httpErrors",
  "httpLatencyMeanMs",
  "httpLatencyP95Ms",
  "messagesCreated",
  "usersCreated",
  "uploadsCreated",
  "reactionsCreated",
] as const;
const CONNECTION_FIELDS = [
  "socketConnections",
  "connectedUsers",
  "socketConnects",
  "socketDisconnects",
  "pingMeanMs",
  "pingP95Ms",
  "pingMaxMs",
  "pingSamples",
  "callsActive",
  "callParticipants",
  "callCameras",
  "callScreens",
] as const;
type Metric = (typeof SERVER_FIELDS)[number] | (typeof ACTIVITY_FIELDS)[number] | (typeof CONNECTION_FIELDS)[number];
export type AnalyticsSampleInput = Partial<Record<Metric, number | null>> & {
  nodeId: string;
  capturedAt: Date;
  intervalSeconds: number;
  platform?: string;
  arch?: string;
  nodeVersion?: string;
  cpuCount?: number;
  regions: Array<{ label: string; count: number }> | null;
};
export class AnalyticsValidationError extends Error {}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const count = (value: unknown): number | null => {
  const n = finite(value);
  return n === null ? null : Math.floor(n);
};
/** a saved layout's widgets: what it shows, and any widget added since it was saved */
function shownWidgets(saved: any): AnalyticsWidget[] {
  const shown: unknown[] = Array.isArray(saved) ? saved : Array.isArray(saved?.shown) ? saved.shown : [];
  const known: unknown[] = Array.isArray(saved) ? ORIGINAL_WIDGETS : Array.isArray(saved?.known) ? saved.known : [];
  // in the saved order, with any new ones after
  const order = (widget: AnalyticsWidget) => (shown.includes(widget) ? shown.indexOf(widget) : shown.length);
  return ANALYTICS_WIDGETS.filter((widget) => shown.includes(widget) || !known.includes(widget)).sort(
    (a, b) => order(a) - order(b),
  );
}

const parsedJson = (value: any): any => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};
const validateObject = (value: unknown, allowed: readonly string[]): Record<string, unknown> => {
  if (!object(value) || Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new AnalyticsValidationError("Provide an object containing only supported analytics settings.");
  }
  return value;
};
const iso = (value: any): string | null => (value ? new Date(value).toISOString() : null);
const REGION_LABELS = new Set([
  "Africa",
  "America",
  "Antarctica",
  "Arctic",
  "Asia",
  "Atlantic",
  "Australia",
  "Europe",
  "Indian",
  "Pacific",
  "Unknown",
  "UTC",
]);
let lastPruneAt = 0;
const readCache = new Map<string, { expires: number; value: Promise<any> }>();

export default class AnalyticsService {
  static invalidateCache(): void {
    readCache.clear();
  }

  private static async cached<T>(key: string, read: () => Promise<T>): Promise<T> {
    const cached = readCache.get(key);
    if (cached && cached.expires > Date.now()) return cached.value;
    // Bounded across ranges; sharing the in-flight promise also combines simultaneous admin requests.
    if (readCache.size >= 12) readCache.delete(readCache.keys().next().value!);
    const entry = { expires: Date.now() + 30_000, value: read() };
    readCache.set(key, entry);
    try {
      return await entry.value;
    } catch (error) {
      if (readCache.get(key) === entry) readCache.delete(key);
      throw error;
    }
  }

  static async getSettings(): Promise<IAnalyticsSettings> {
    const row = await AnalyticsSetting.findByPk(1, { raw: true });
    return Object.fromEntries(
      Object.entries(DEFAULT_SETTINGS).map(([key, value]) => [
        key,
        typeof value === "boolean" ? Boolean(row?.[key] ?? value) : Number(row?.[key] ?? value),
      ]),
    ) as unknown as IAnalyticsSettings;
  }

  static async updateSettings(input: unknown): Promise<IAnalyticsSettings> {
    const data = validateObject(input, Object.keys(DEFAULT_SETTINGS));
    for (const [key, value] of Object.entries(data)) {
      if (key === "retentionDays") {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 365) {
          throw new AnalyticsValidationError("Retention must be a whole number between 1 and 365 days.");
        }
      } else if (typeof value !== "boolean") {
        throw new AnalyticsValidationError(`${key} must be a boolean.`);
      }
    }
    await AnalyticsSetting.findOrCreate({ where: { id: 1 }, defaults: DEFAULT_SETTINGS });
    await AnalyticsSetting.update(data, { where: { id: 1 } });
    AnalyticsService.invalidateCache();
    await AnalyticsService.purgeExpiredSamples();
    return AnalyticsService.getSettings();
  }

  static async getPreferences(userId: number): Promise<IAnalyticsPreferences> {
    const row = await AnalyticsDashboard.findByPk(userId, { raw: true });
    if (!row) return { ...DEFAULT_PREFERENCES, widgets: [...DEFAULT_PREFERENCES.widgets] };
    return {
      range: row.range,
      widgets: shownWidgets(parsedJson(row.widgets)),
      chartStyle: row.chartStyle,
      autoRefresh: !!row.autoRefresh,
    };
  }

  static async updatePreferences(userId: number, input: unknown): Promise<IAnalyticsPreferences> {
    const data = validateObject(input, Object.keys(DEFAULT_PREFERENCES));
    if (data.range !== undefined && !(ANALYTICS_RANGES as readonly unknown[]).includes(data.range))
      throw new AnalyticsValidationError("Choose a supported dashboard range.");
    if (
      data.widgets !== undefined &&
      (!Array.isArray(data.widgets) ||
        data.widgets.length > ANALYTICS_WIDGETS.length ||
        data.widgets.some((widget) => !(ANALYTICS_WIDGETS as readonly unknown[]).includes(widget)) ||
        new Set(data.widgets).size !== data.widgets.length)
    )
      throw new AnalyticsValidationError("Choose each supported dashboard widget at most once.");
    if (data.chartStyle !== undefined && data.chartStyle !== "area" && data.chartStyle !== "line")
      throw new AnalyticsValidationError("Chart style must be area or line.");
    if (data.autoRefresh !== undefined && typeof data.autoRefresh !== "boolean")
      throw new AnalyticsValidationError("Auto-refresh must be a boolean.");
    // saved with the widgets that exist now, so any added later are shown rather than taken as hidden
    if (data.widgets !== undefined) data.widgets = { shown: data.widgets, known: [...ANALYTICS_WIDGETS] };
    await AnalyticsDashboard.findOrCreate({ where: { userId }, defaults: DEFAULT_PREFERENCES });
    await AnalyticsDashboard.update(data, { where: { userId } });
    return AnalyticsService.getPreferences(userId);
  }

  static async purgeExpiredSamples(now = new Date()): Promise<number> {
    const settings = await AnalyticsService.getSettings();
    const removed = await AnalyticsSample.destroy({
      where: { bucketMs: { [Op.lt]: now.getTime() - settings.retentionDays * DAY } },
    });
    lastPruneAt = now.getTime();
    return removed;
  }

  static async writeSample(input: AnalyticsSampleInput): Promise<void> {
    const settings = await AnalyticsService.getSettings();
    const now = new Date();
    if (now.getTime() - lastPruneAt >= 3_600_000) await AnalyticsService.purgeExpiredSamples(now);
    if (!settings.enabled) return;
    if (
      !input.nodeId ||
      input.nodeId.length > 96 ||
      !Number.isFinite(input.capturedAt?.getTime()) ||
      !Number.isFinite(input.intervalSeconds) ||
      input.intervalSeconds <= 0
    )
      throw new AnalyticsValidationError("Invalid analytics sample identity or interval.");
    const bucketMs = Math.floor(input.capturedAt.getTime() / MINUTE) * MINUTE;
    if (bucketMs < now.getTime() - settings.retentionDays * DAY) return;
    const row: Record<string, unknown> = {
      nodeId: input.nodeId,
      bucketMs,
      capturedAt: input.capturedAt,
      intervalSeconds: input.intervalSeconds,
      regions: null,
      platform: null,
      arch: null,
      nodeVersion: null,
      cpuCount: null,
    };
    for (const [enabled, fields] of [
      [settings.serverMetrics, SERVER_FIELDS],
      [settings.activity, ACTIVITY_FIELDS],
      [settings.connections, CONNECTION_FIELDS],
    ] as const) {
      for (const field of fields) row[field] = enabled ? finite(input[field]) : null;
    }
    if (settings.serverMetrics) {
      for (const key of ["platform", "arch", "nodeVersion"] as const)
        row[key] = typeof input[key] === "string" ? input[key].slice(0, 32) : null;
      row.cpuCount = count(input.cpuCount);
    }
    if (settings.regions && Array.isArray(input.regions)) {
      const regions = new Map<string, number>();
      for (const item of input.regions) {
        const label = REGION_LABELS.has(item.label) ? item.label : "Unknown";
        const n = count(item.count);
        if (n !== null && n > 0) regions.set(label, (regions.get(label) ?? 0) + n);
      }
      row.regions = [...regions].map(([label, count]) => ({ label, count }));
    }
    // A retry for one process/minute replaces the same sample instead of inflating counters.
    await AnalyticsSample.upsert(row);
    AnalyticsService.invalidateCache();
  }

  /** a preset (`range`), or a window of its own in epoch milliseconds (`start` and `end`), as the query has them */
  static async getDashboard(
    userId: number,
    request: { range?: unknown; start?: unknown; end?: unknown } = {},
    now = new Date(),
  ): Promise<IAnalyticsDashboard> {
    const custom = request.start !== undefined || request.end !== undefined;
    if (!custom && request.range !== undefined && !(ANALYTICS_RANGES as readonly unknown[]).includes(request.range))
      throw new AnalyticsValidationError(`Range must be one of ${ANALYTICS_RANGES.join(", ")}.`);
    const [settings, preferences] = await Promise.all([
      AnalyticsService.getSettings(),
      AnalyticsService.getPreferences(userId),
    ]);
    const retained = now.getTime() - settings.retentionDays * DAY;
    const range = custom ? null : ((request.range ?? preferences.range) as AnalyticsRange);
    let start: number;
    let end = now.getTime();
    if (range) {
      start = end - RANGE_HOURS[range] * 60 * MINUTE;
    } else {
      const [from, to] = [Number(request.start), Number(request.end)];
      if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to)
        throw new AnalyticsValidationError("Choose a window with a start before its end.");
      end = Math.min(to, end);
      start = Math.max(from, retained);
      // too short to chart: the last ten minutes of it
      if (end - start < MIN_WINDOW) start = end - MIN_WINDOW;
    }
    const bucketMinutes = bucketMinutesFor(end - start);
    const bucketSize = bucketMinutes * MINUTE;
    const cutoff = Math.max(start, retained);
    const [series, regions, nodes, totalsAndCategories, bounds] = await Promise.all([
      AnalyticsService.series(cutoff, end, bucketSize),
      AnalyticsService.cached(`regions:${Math.floor(cutoff / MINUTE)}:${Math.floor(end / MINUTE)}`, () =>
        AnalyticsService.regions(cutoff, end),
      ),
      AnalyticsService.nodes(cutoff, end),
      AnalyticsService.cached(`inventory:${settings.profiles}`, () => AnalyticsService.inventory(settings)),
      AnalyticsSample.findOne({
        attributes: [
          [sequelize.fn("MIN", sequelize.col("capturedAt")), "first"],
          [sequelize.fn("MAX", sequelize.col("capturedAt")), "last"],
        ],
        where: { bucketMs: { [Op.gte]: now.getTime() - settings.retentionDays * DAY } },
        raw: true,
      }),
    ]);
    // Gaps remain null: downtime, disabled collection and dates before installation are not zero activity.
    const byTime = new Map<number, IAnalyticsPoint>(
      series.map((point: IAnalyticsPoint) => [new Date(point.timestamp).getTime(), point]),
    );
    const filled: IAnalyticsPoint[] = [];
    for (let time = Math.floor(start / bucketSize) * bucketSize; time <= end; time += bucketSize) {
      filled.push(byTime.get(time) ?? AnalyticsService.emptyPoint(time));
    }
    return {
      generatedAt: now.toISOString(),
      range,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      bucketMinutes,
      collectionStartedAt: iso(bounds?.first),
      latestSampleAt: iso(bounds?.last),
      settings,
      preferences,
      totals: totalsAndCategories.totals,
      series: filled,
      breakdowns: { ...totalsAndCategories.breakdowns, regions },
      nodes,
    };
  }

  private static emptyPoint(time: number): IAnalyticsPoint {
    return {
      timestamp: new Date(time).toISOString(),
      samples: 0,
      messages: null,
      registrations: null,
      uploads: null,
      reactions: null,
      connections: null,
      disconnections: null,
      onlineUsers: null,
      activeSockets: null,
      requests: null,
      errors: null,
      requestLatencyMs: null,
      pingMs: null,
      pingMaxMs: null,
      processCpuPercent: null,
      hostCpuPercent: null,
      processMemoryBytes: null,
      heapUsedBytes: null,
      hostMemoryUsedBytes: null,
      hostMemoryTotalBytes: null,
      eventLoopDelayMs: null,
      eventLoopDelayMaxMs: null,
      calls: null,
      callParticipants: null,
      callCameras: null,
      callScreens: null,
      redisMemoryBytes: null,
      redisClients: null,
      redisOpsPerSec: null,
      redisHitRatePercent: null,
      redisKeys: null,
    };
  }

  private static async series(start: number, end: number, bucketSize: number): Promise<IAnalyticsPoint[]> {
    const q = (name: string) => sequelize.getQueryInterface().queryGenerator.quoteIdentifier(name);
    const sum = {
      messages: "messagesCreated",
      registrations: "usersCreated",
      uploads: "uploadsCreated",
      reactions: "reactionsCreated",
      connections: "socketConnects",
      disconnections: "socketDisconnects",
      requests: "httpRequests",
      errors: "httpErrors",
    };
    const avg = {
      processCpuPercent: "processCpuPercent",
      hostCpuPercent: "hostCpuPercent",
      processMemoryBytes: "processRssBytes",
      heapUsedBytes: "processHeapUsedBytes",
      hostMemoryUsedBytes: "hostMemoryUsedBytes",
      hostMemoryTotalBytes: "hostMemoryTotalBytes",
      eventLoopDelayMs: "eventLoopLagMs",
      // cluster-wide: every process reports the same figure, so an average is the figure
      calls: "callsActive",
      callParticipants: "callParticipants",
      callCameras: "callCameras",
      callScreens: "callScreens",
      redisMemoryBytes: "redisMemoryBytes",
      redisClients: "redisClients",
      redisOpsPerSec: "redisOpsPerSec",
      redisHitRatePercent: "redisHitRatePercent",
      redisKeys: "redisKeys",
    };
    const bucket = `${q("bucketMs")} - (${q("bucketMs")} % :bucketSize)`;
    const weighted = (field: string, weight: string) =>
      `SUM(${q(field)} * ${q(weight)}) * 1.0 / NULLIF(SUM(CASE WHEN ${q(field)} IS NOT NULL THEN ${q(weight)} END), 0)`;
    const selects = [
      `${bucket} AS ${q("bucket")}`,
      `COUNT(*) AS ${q("samples")}`,
      ...Object.entries(sum).map(([alias, column]) => `SUM(${q(column)}) AS ${q(alias)}`),
      ...Object.entries(avg).map(([alias, column]) => `AVG(${q(column)}) AS ${q(alias)}`),
      `${weighted("httpLatencyMeanMs", "httpRequests")} AS ${q("requestLatencyMs")}`,
      `${weighted("pingMeanMs", "pingSamples")} AS ${q("pingMs")}`,
      `MAX(${q("pingMaxMs")}) AS ${q("pingMaxMs")}`,
      `MAX(${q("eventLoopLagMaxMs")}) AS ${q("eventLoopDelayMaxMs")}`,
      // Sum concurrent processes per minute, then average those minute totals across the chart bucket.
      `SUM(${q("socketConnections")}) * 1.0 / NULLIF(COUNT(DISTINCT CASE WHEN ${q("socketConnections")} IS NOT NULL THEN ${q("bucketMs")} END), 0) AS ${q("activeSockets")}`,
      `SUM(${q("connectedUsers")}) * 1.0 / NULLIF(COUNT(DISTINCT CASE WHEN ${q("connectedUsers")} IS NOT NULL THEN ${q("bucketMs")} END), 0) AS ${q("onlineUsers")}`,
    ];
    const rows = await sequelize.query(
      `SELECT ${selects.join(", ")} FROM ${q("AnalyticsSamples")} WHERE ${q("bucketMs")} >= :start AND ${q("bucketMs")} <= :end GROUP BY ${bucket} ORDER BY ${q("bucket")} ASC`,
      { replacements: { start, end, bucketSize }, type: QueryTypes.SELECT },
    );
    return rows.map((row: any) => {
      const point = AnalyticsService.emptyPoint(Number(row.bucket));
      for (const key of Object.keys(point))
        if (key !== "timestamp") point[key] = row[key] === null ? null : Number(row[key]);
      return point;
    });
  }

  private static async regions(start: number, end: number): Promise<IAnalyticsCategory[]> {
    const totals = new Map<string, number>();
    let lastTime = start - 1;
    let lastId = 0;
    // Keyset pages keep long retention windows bounded in memory, on the time index.
    while (true) {
      const rows = await AnalyticsSample.findAll({
        attributes: ["id", "bucketMs", "regions"],
        raw: true,
        limit: 2000,
        where: {
          bucketMs: { [Op.gte]: start, [Op.lte]: end },
          regions: { [Op.ne]: null },
          [Op.or]: [{ bucketMs: { [Op.gt]: lastTime } }, { bucketMs: lastTime, id: { [Op.gt]: lastId } }],
        },
        order: [
          ["bucketMs", "ASC"],
          ["id", "ASC"],
        ],
      });
      for (const row of rows) {
        const values = parsedJson(row.regions);
        if (!Array.isArray(values)) continue;
        for (const entry of values) {
          if (REGION_LABELS.has(entry.label) && finite(entry.count) !== null)
            totals.set(entry.label, (totals.get(entry.label) ?? 0) + entry.count);
        }
      }
      if (rows.length < 2000) break;
      lastTime = Number(rows[rows.length - 1].bucketMs);
      lastId = rows[rows.length - 1].id;
    }
    return [...totals].map(([label, value]) => ({ key: label, label, value })).sort((a, b) => b.value - a.value);
  }

  private static async nodes(start: number, end: number): Promise<IAnalyticsNode[]> {
    const q = (name: string) => sequelize.getQueryInterface().queryGenerator.quoteIdentifier(name);
    const table = q("AnalyticsSamples");
    const rows = await sequelize.query(
      `SELECT s.* FROM ${table} s INNER JOIN (SELECT ${q("nodeId")}, MAX(${q("bucketMs")}) AS latest FROM ${table} WHERE ${q("bucketMs")} >= :start AND ${q("bucketMs")} <= :end AND ${q("uptimeSeconds")} IS NOT NULL GROUP BY ${q("nodeId")}) n ON s.${q("nodeId")} = n.${q("nodeId")} AND s.${q("bucketMs")} = n.latest ORDER BY s.${q("bucketMs")} DESC LIMIT 64`,
      { replacements: { start, end }, type: QueryTypes.SELECT },
    );
    return rows.map((row: any) => ({
      nodeId: row.nodeId,
      sampledAt: iso(row.capturedAt)!,
      platform: row.platform ?? "unknown",
      arch: row.arch ?? "unknown",
      nodeVersion: row.nodeVersion ?? "unknown",
      cpuCount: Number(row.cpuCount ?? 0),
      uptimeSeconds: Number(row.uptimeSeconds),
      processCpuPercent: finite(row.processCpuPercent),
      hostCpuPercent: finite(row.hostCpuPercent),
      processMemoryBytes: finite(row.processRssBytes),
      heapUsedBytes: finite(row.processHeapUsedBytes),
      hostMemoryUsedBytes: finite(row.hostMemoryUsedBytes),
      hostMemoryTotalBytes: finite(row.hostMemoryTotalBytes),
      eventLoopDelayMs: finite(row.eventLoopLagMs),
      eventLoopDelayMaxMs: finite(row.eventLoopLagMaxMs),
    }));
  }

  private static async inventory(settings: IAnalyticsSettings) {
    const group = async (model: any, field: string, fallback: string): Promise<IAnalyticsCategory[]> => {
      const rows = await model.findAll({
        attributes: [field, [sequelize.fn("COUNT", sequelize.col("id")), "value"]],
        group: [field],
        raw: true,
      });
      const merged = new Map<string, number>();
      for (const row of rows) {
        const key = row[field] || fallback;
        merged.set(key, (merged.get(key) ?? 0) + Number(row.value));
      }
      return [...merged].map(([key, value]) => ({ key, label: key, value })).sort((a, b) => b.value - a.value);
    };
    const [
      users,
      servers,
      channels,
      messages,
      mediaFiles,
      mediaBytes,
      pendingApprovals,
      avatarShapes,
      channelTypes,
      mediaTypes,
      instanceRoles,
    ] = await Promise.all([
      database.User.count(),
      database.Server.count(),
      database.Channel.count(),
      database.Message.count(),
      database.Media.count(),
      database.Media.sum("mediaSize"),
      database.User.count({ where: { instanceRole: "NEW" } }),
      settings.profiles ? group(database.User, "avatarShape", "circle") : [],
      group(database.Channel, "type", "unknown"),
      group(database.Media, "mediaType", "unknown"),
      group(database.User, "instanceRole", "USER"),
    ]);
    return {
      totals: { users, servers, channels, messages, mediaFiles, mediaBytes: Number(mediaBytes || 0), pendingApprovals },
      breakdowns: { avatarShapes, channelTypes, mediaTypes, instanceRoles },
    };
  }
}

export const getAnalyticsCollectionSettings = () => AnalyticsService.getSettings();
export const persistAnalyticsSample = (sample: AnalyticsSampleInput) => AnalyticsService.writeSample(sample);
export const purgeExpiredSamples = (now?: Date) => AnalyticsService.purgeExpiredSamples(now);
