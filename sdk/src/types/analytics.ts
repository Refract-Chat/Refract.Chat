import type { IApiResponse } from "./api.response.js";

export const ANALYTICS_RANGES = ["30m", "1h", "6h", "24h", "7d", "30d", "90d"] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
/** a window of its own, such as a zoomed-in chart: epoch milliseconds */
export type AnalyticsWindow = { start: number; end: number };
export const ANALYTICS_WIDGETS = [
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
  "calls",
  "redis",
] as const;
export type AnalyticsWidget = (typeof ANALYTICS_WIDGETS)[number];

/** Instance-wide collection policy. Hiding a widget does not change collection. */
export interface IAnalyticsSettings {
  enabled: boolean;
  activity: boolean;
  connections: boolean;
  regions: boolean;
  serverMetrics: boolean;
  profiles: boolean;
  retentionDays: number;
}

export interface IAnalyticsPreferences {
  range: AnalyticsRange;
  widgets: AnalyticsWidget[];
  chartStyle: "area" | "line";
  autoRefresh: boolean;
}

export interface IAnalyticsCategory {
  key: string;
  label: string;
  value: number;
}

/** Null means unavailable or collection disabled, never zero. Event counters are
 * summed; CPU/memory gauges average reporting processes and latency is sample
 * weighted. Presence sums reporting processes per minute, then averages minutes;
 * an account connected to several processes may be counted several times. */
export interface IAnalyticsPoint {
  timestamp: string;
  samples: number;
  messages: number | null;
  registrations: number | null;
  uploads: number | null;
  reactions: number | null;
  connections: number | null;
  disconnections: number | null;
  onlineUsers: number | null;
  activeSockets: number | null;
  requests: number | null;
  errors: number | null;
  requestLatencyMs: number | null;
  pingMs: number | null;
  pingMaxMs: number | null;
  processCpuPercent: number | null;
  hostCpuPercent: number | null;
  processMemoryBytes: number | null;
  heapUsedBytes: number | null;
  hostMemoryUsedBytes: number | null;
  hostMemoryTotalBytes: number | null;
  eventLoopDelayMs: number | null;
  /** the longest single stall, which the mean hides */
  eventLoopDelayMaxMs: number | null;
  /** calls in progress and who is in them, from the voice server, averaged per bucket */
  calls: number | null;
  callParticipants: number | null;
  callCameras: number | null;
  callScreens: number | null;
  /** the Redis server the instance shares, averaged per bucket */
  redisMemoryBytes: number | null;
  redisClients: number | null;
  redisOpsPerSec: number | null;
  /** lookups that found their key, of all lookups in the interval */
  redisHitRatePercent: number | null;
  redisKeys: number | null;
}

export interface IAnalyticsNode {
  nodeId: string;
  sampledAt: string;
  platform: string;
  arch: string;
  nodeVersion: string;
  cpuCount: number;
  uptimeSeconds: number;
  processCpuPercent: number | null;
  hostCpuPercent: number | null;
  processMemoryBytes: number | null;
  heapUsedBytes: number | null;
  hostMemoryUsedBytes: number | null;
  hostMemoryTotalBytes: number | null;
  eventLoopDelayMs: number | null;
  /** the longest single stall, which the mean hides */
  eventLoopDelayMaxMs: number | null;
}

export interface IAnalyticsDashboard {
  generatedAt: string;
  /** the preset shown, or null for a window of its own */
  range: AnalyticsRange | null;
  start: string;
  end: string;
  bucketMinutes: number;
  collectionStartedAt: string | null;
  latestSampleAt: string | null;
  settings: IAnalyticsSettings;
  preferences: IAnalyticsPreferences;
  totals: {
    users: number;
    servers: number;
    channels: number;
    messages: number;
    mediaFiles: number;
    mediaBytes: number;
    pendingApprovals: number;
  };
  series: IAnalyticsPoint[];
  breakdowns: {
    /** Connection samples grouped by coarse client-reported timezone region,
     * not verified geographic location or unique people. */
    regions: IAnalyticsCategory[];
    avatarShapes: IAnalyticsCategory[];
    channelTypes: IAnalyticsCategory[];
    mediaTypes: IAnalyticsCategory[];
    instanceRoles: IAnalyticsCategory[];
  };
  nodes: IAnalyticsNode[];
}

export interface IAnalyticsDashboardResponse extends IApiResponse {
  dashboard: IAnalyticsDashboard;
}
export interface IAnalyticsSettingsResponse extends IApiResponse {
  settings: IAnalyticsSettings;
}
export interface IAnalyticsPreferencesResponse extends IApiResponse {
  preferences: IAnalyticsPreferences;
}
