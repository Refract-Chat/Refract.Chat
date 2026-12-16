import React from "react";
import { createRoot } from "react-dom/client";
import {
  api,
  ANALYTICS_WIDGETS,
  type AnalyticsRange,
  type AnalyticsWindow,
  type IAnalyticsDashboard,
  type IAnalyticsPreferences,
  type IAnalyticsSettings,
} from "@refract-chat/sdk";
import { InstanceAnalyticsDashboard } from "../../src/components/analytics/InstanceAnalyticsDashboard";
import "./styles.css";

const query = new URLSearchParams(location.search);
const now = Date.now();
let preferences: IAnalyticsPreferences = JSON.parse(sessionStorage.getItem("analytics-preferences") ?? "null") ?? {
  range: "24h",
  widgets: [...ANALYTICS_WIDGETS],
  chartStyle: "area",
  autoRefresh: false,
};
let settings: IAnalyticsSettings = JSON.parse(sessionStorage.getItem("analytics-settings") ?? "null") ?? {
  enabled: !query.has("empty"),
  activity: true,
  connections: true,
  regions: true,
  serverMetrics: true,
  profiles: true,
  retentionDays: 90,
};

const probe = {
  reads: [] as (AnalyticsRange | AnalyticsWindow | undefined)[],
  preferenceSaves: [] as Partial<IAnalyticsPreferences>[],
  settingsSaves: [] as Partial<IAnalyticsSettings>[],
  failRead: query.has("error"),
  failSave: false,
  holdRead: false,
  releaseRead: () => {},
};
(window as any).analyticsProbe = probe;

function snapshot(window: AnalyticsRange | AnalyticsWindow): IAnalyticsDashboard {
  const empty = query.has("empty");
  const range = typeof window === "string" ? window : null;
  return {
    generatedAt: new Date().toISOString(),
    range,
    start: new Date(range ? now - 86400000 : (window as AnalyticsWindow).start).toISOString(),
    end: new Date(range ? now : (window as AnalyticsWindow).end).toISOString(),
    bucketMinutes: range === "24h" ? 15 : 60,
    collectionStartedAt: empty ? null : new Date(now - 86400000).toISOString(),
    latestSampleAt: empty ? null : new Date(now).toISOString(),
    settings: { ...settings },
    preferences: structuredClone(preferences),
    totals: {
      users: 240,
      servers: 12,
      channels: 80,
      messages: 12345,
      mediaFiles: 128,
      mediaBytes: 4294967296,
      pendingApprovals: 3,
    },
    series: empty
      ? []
      : Array.from({ length: 24 }, (_, index) => ({
          timestamp: new Date(now - (23 - index) * 3600000).toISOString(),
          samples: 4,
          messages: 10 + index * 3,
          registrations: index % 3,
          uploads: index % 5,
          reactions: 5 + index,
          connections: 5 + (index % 7),
          disconnections: index % 4,
          onlineUsers: 40 + index,
          activeSockets: 50 + index,
          requests: 300 + index * 10,
          calls: 1 + (index % 3),
          callParticipants: 3 + (index % 5),
          callCameras: index % 2,
          callScreens: index % 3 === 0 ? 1 : 0,
          redisMemoryBytes: (40 + index) * 1024 ** 2,
          redisClients: 6,
          redisOpsPerSec: 120 + index * 4,
          redisHitRatePercent: 92 + (index % 4),
          redisKeys: 600 + index,
          errors: index % 3,
          requestLatencyMs: 12 + (index % 8),
          pingMs: 28 + (index % 12),
          pingMaxMs: 65 + index,
          processCpuPercent: 12 + index,
          hostCpuPercent: 20 + (index % 10),
          processMemoryBytes: (256 + index) * 1024 ** 2,
          heapUsedBytes: (128 + index) * 1024 ** 2,
          hostMemoryUsedBytes: 5 * 1024 ** 3,
          hostMemoryTotalBytes: 16 * 1024 ** 3,
          eventLoopDelayMs: 2.4,
          eventLoopDelayMaxMs: 18,
        })),
    breakdowns: {
      regions: empty
        ? []
        : [
            { key: "Australia", label: "Australia", value: 60 },
            { key: "Europe", label: "Europe", value: 30 },
            { key: "America", label: "America", value: 10 },
          ],
      avatarShapes: settings.profiles
        ? [
            { key: "circle", label: "Circle", value: 170 },
            { key: "hexagon", label: "Hexagon", value: 70 },
          ]
        : [],
      channelTypes: [
        { key: "TEXT", label: "Text", value: 64 },
        { key: "VOICE", label: "Voice", value: 16 },
      ],
      mediaTypes: [
        { key: "image", label: "Images", value: 100 },
        { key: "video", label: "Videos", value: 28 },
      ],
      instanceRoles: [
        { key: "USER", label: "User", value: 238 },
        { key: "ADMIN", label: "Admin", value: 2 },
      ],
    },
    nodes: empty
      ? []
      : [
          {
            nodeId: "refract-node-1",
            sampledAt: new Date(now - 600000).toISOString(),
            platform: "linux",
            arch: "x64",
            nodeVersion: "v22.15.0",
            cpuCount: 8,
            uptimeSeconds: 96000,
            processCpuPercent: 15,
            hostCpuPercent: null,
            processMemoryBytes: 256 * 1024 ** 2,
            heapUsedBytes: 128 * 1024 ** 2,
            hostMemoryUsedBytes: 5 * 1024 ** 3,
            hostMemoryTotalBytes: 16 * 1024 ** 3,
            eventLoopDelayMs: 2.4,
            eventLoopDelayMaxMs: 18,
          },
          {
            nodeId: "refract-node-2",
            sampledAt: new Date(now - 30000).toISOString(),
            platform: "linux",
            arch: "x64",
            nodeVersion: "v22.15.0",
            cpuCount: 8,
            uptimeSeconds: 3600,
            processCpuPercent: 12,
            hostCpuPercent: null,
            processMemoryBytes: 256 * 1024 ** 2,
            heapUsedBytes: 120 * 1024 ** 2,
            hostMemoryUsedBytes: 5 * 1024 ** 3,
            hostMemoryTotalBytes: 16 * 1024 ** 3,
            eventLoopDelayMs: 1.8,
            eventLoopDelayMaxMs: 12,
          },
        ],
  };
}

api.admin.getAnalytics = async (range) => {
  probe.reads.push(range);
  const result = snapshot(range ?? preferences.range);
  if (probe.holdRead) {
    probe.holdRead = false;
    await new Promise<void>((resolve) => {
      probe.releaseRead = resolve;
    });
  }
  if (probe.failRead) throw new Error("The telemetry database is unavailable.");
  return { success: true, dashboard: result };
};
api.admin.updateAnalyticsPreferences = async (update) => {
  if (probe.failSave) throw new Error("Could not persist preferences.");
  probe.preferenceSaves.push(structuredClone(update));
  preferences = { ...preferences, ...update };
  sessionStorage.setItem("analytics-preferences", JSON.stringify(preferences));
  return { success: true, preferences: structuredClone(preferences) };
};
api.admin.updateAnalyticsSettings = async (update) => {
  probe.settingsSaves.push(structuredClone(update));
  settings = { ...settings, ...update };
  sessionStorage.setItem("analytics-settings", JSON.stringify(settings));
  return { success: true, settings: { ...settings } };
};

createRoot(document.getElementById("root")!).render(
  <main className="min-h-screen bg-background p-4 text-foreground sm:p-8">
    <div className="mx-auto max-w-6xl">
      <InstanceAnalyticsDashboard />
    </div>
  </main>,
);
