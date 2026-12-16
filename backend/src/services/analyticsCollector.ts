import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import type { RequestHandler } from "express";
import type { Server, Socket } from "socket.io";
import type { IAnalyticsSettings } from "@refract-chat/sdk";
import type { AnalyticsSampleInput } from "./analytics";

const SAMPLE_INTERVAL_MS = 60_000;
const MAX_LATENCY_SAMPLES = 4096;
const TIMEZONE_REGIONS = new Set([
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
]);

/** Only coarse, validated timezone areas leave memory. This is not IP geolocation. */
export function timezoneRegion(value: unknown): string {
  if (typeof value !== "string" || value.length > 100) return "Unknown";
  try {
    const canonical = new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
    if (canonical === "UTC" || canonical === "Etc/UTC") return "UTC";
    const region = canonical.split("/")[0];
    return TIMEZONE_REGIONS.has(region) ? region : "Unknown";
  } catch {
    return "Unknown";
  }
}

/** Exact count/mean/max with a bounded uniform reservoir for the approximate p95. */
class Latencies {
  count = 0;
  total = 0;
  max = 0;
  private values: number[] = [];

  add(value: number) {
    if (!Number.isFinite(value) || value < 0) return;
    this.count++;
    this.total += value;
    this.max = Math.max(this.max, value);
    if (this.values.length < MAX_LATENCY_SAMPLES) this.values.push(value);
    else {
      const index = Math.floor(Math.random() * this.count);
      if (index < MAX_LATENCY_SAMPLES) this.values[index] = value;
    }
  }

  summary() {
    const sorted = [...this.values].sort((a, b) => a - b);
    return {
      count: this.count,
      mean: this.count ? this.total / this.count : null,
      max: this.count ? this.max : null,
      p95: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
    };
  }
}

type Activity = "messagesCreated" | "usersCreated" | "uploadsCreated" | "reactionsCreated";
interface CommitTransaction {
  parent?: CommitTransaction;
  finished?: string;
  afterCommit(callback: () => void): void;
}
interface CollectorOptions {
  getSettings(): Promise<IAnalyticsSettings>;
  persistSample(sample: AnalyticsSampleInput): Promise<unknown>;
  purgeExpiredSamples?(): Promise<unknown>;
  warn?(message: string): void;
  /** figures for the whole instance (calls, Redis), read once a sample */
  readGauges?(): Promise<Partial<AnalyticsSampleInput>>;
  /** Injectable for isolated tests. Production always uses one minute. */
  intervalMs?: number;
}
export interface AnalyticsCollector {
  middleware: RequestHandler;
  ready: Promise<void>;
  sampleNow(): Promise<void>;
  recordActivity(kind: Activity, count?: number, transaction?: CommitTransaction): void;
  stop(): void;
}

const collectors = new WeakMap<Server, AnalyticsCollector>();

function hostCpuTimes() {
  return os.cpus().reduce(
    (sum, cpu) => ({
      idle: sum.idle + cpu.times.idle,
      total: sum.total + Object.values(cpu.times).reduce((total, value) => total + value, 0),
    }),
    { idle: 0, total: 0 },
  );
}

/** One collector per Socket.IO server. No external telemetry service, IPs or content. */
export function startAnalyticsCollector(io: Server, options: CollectorOptions): AnalyticsCollector {
  const existing = collectors.get(io);
  if (existing) return existing;

  const nodeId = `${createHash("sha256").update(os.hostname()).digest("hex").slice(0, 10)}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const delay = monitorEventLoopDelay({ resolution: 20 });
  let delayEnabled = false;
  let stopped = false;
  let settings: IAnalyticsSettings | undefined;
  let lastSampleAt = performance.now();
  let previousProcessCpu = process.cpuUsage();
  let previousHostCpu = hostCpuTimes();
  let http = new Latencies();
  let pings = new Latencies();
  let errors = 0;
  let connects = 0;
  let disconnects = 0;
  let activity = emptyActivity();
  let lastWarningAt = -Infinity;
  let pending: Promise<void> | undefined;
  let purgePending = false;
  const sockets = new Map<Socket, { userId: number; region?: string; detach(): void }>();

  function emptyActivity() {
    return { messagesCreated: 0, usersCreated: 0, uploadsCreated: 0, reactionsCreated: 0 };
  }
  const active = (category: "activity" | "connections" | "regions" | "serverMetrics") =>
    !stopped && !!settings?.enabled && !!settings[category];
  function warn() {
    if (performance.now() - lastWarningAt < 300_000) return;
    lastWarningAt = performance.now();
    // Avoid logging SQL errors or payloads; missing migrations must never stop the app.
    options.warn?.("Analytics sampling is temporarily unavailable; normal application traffic is unaffected.");
  }
  function resetCounters() {
    http = new Latencies();
    pings = new Latencies();
    errors = connects = disconnects = 0;
    activity = emptyActivity();
  }
  function applySettings(next: IAnalyticsSettings | undefined) {
    settings = next;
    if (!active("activity")) {
      http = new Latencies();
      errors = 0;
      activity = emptyActivity();
    }
    if (!active("connections")) {
      pings = new Latencies();
      connects = disconnects = 0;
    }
    if (!active("regions")) for (const socket of sockets.values()) socket.region = undefined;
    if (active("serverMetrics") !== delayEnabled) {
      delayEnabled = active("serverMetrics");
      if (delayEnabled) delay.enable();
      else delay.disable();
      delay.reset();
    }
  }

  function observeSocket(socket: Socket, newConnection = true) {
    const userId = Number(socket.data.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0 || sockets.has(socket)) return;
    if (newConnection && active("connections")) connects++;
    let pingStartedAt: number | undefined;
    // Engine.IO's actual outgoing heartbeat, including transport queuing time.
    const onPacketCreate = (packet: { type: string }) => {
      if (packet.type === "ping") pingStartedAt = active("connections") ? performance.now() : undefined;
    };
    const onPacket = (packet: { type: string }) => {
      if (packet.type !== "pong" || pingStartedAt === undefined) return;
      if (active("connections")) pings.add(performance.now() - pingStartedAt);
      pingStartedAt = undefined;
    };
    const detach = () => {
      socket.conn.off("packetCreate", onPacketCreate);
      socket.conn.off("packet", onPacket);
      socket.off("disconnect", onDisconnect);
      sockets.delete(socket);
    };
    const onDisconnect = () => {
      if (active("connections")) disconnects++;
      detach();
    };
    socket.conn.on("packetCreate", onPacketCreate);
    socket.conn.on("packet", onPacket);
    socket.once("disconnect", onDisconnect);
    sockets.set(socket, { userId, detach });
  }
  const onConnection = (socket: Socket) => observeSocket(socket);
  io.on("connection", onConnection);
  for (const socket of io.sockets.sockets.values()) observeSocket(socket, false);

  const middleware: RequestHandler = (_req, res, next) => {
    if (!active("activity")) return next();
    const startedAt = performance.now();
    const finish = () => {
      res.off("finish", finish);
      res.off("close", finish);
      if (!active("activity")) return;
      http.add(performance.now() - startedAt);
      if (res.statusCode >= 400 || !res.writableFinished) errors++;
    };
    res.once("finish", finish);
    res.once("close", finish);
    next();
  };

  async function collect() {
    try {
      const nextSettings = await options.getSettings();
      if (stopped) return;
      const observed = {
        activity: active("activity"),
        connections: active("connections"),
        serverMetrics: active("serverMetrics"),
      };
      applySettings(nextSettings);
      // A newly enabled category has no observations for the interval just ended.
      const measured = (category: keyof typeof observed) => observed[category] && active(category);
      const now = performance.now();
      const elapsedMs = Math.max(1, now - lastSampleAt);
      lastSampleAt = now;
      const processCpu = process.cpuUsage();
      const hostCpu = hostCpuTimes();
      const cpuMicros = processCpu.user + processCpu.system - previousProcessCpu.user - previousProcessCpu.system;
      const hostTotal = hostCpu.total - previousHostCpu.total;
      const hostIdle = hostCpu.idle - previousHostCpu.idle;
      previousProcessCpu = processCpu;
      previousHostCpu = hostCpu;
      if (!nextSettings.enabled) {
        resetCounters();
        return;
      }
      const memory = process.memoryUsage();
      const hostMemoryTotal = os.totalmem();
      const httpSummary = http.summary();
      const pingSummary = pings.summary();
      const regionCounts = new Map<string, number>();
      const uniqueUsers = new Set<number>();
      let connected = 0;
      for (const [socket, info] of sockets) {
        if (!socket.connected) continue;
        connected++;
        uniqueUsers.add(info.userId);
        if (active("regions")) {
          const region = (info.region ??= timezoneRegion(socket.handshake.auth.timezone));
          regionCounts.set(region, (regionCounts.get(region) ?? 0) + 1);
        }
      }
      const serverMetric = (value: number) => (measured("serverMetrics") && Number.isFinite(value) ? value : null);
      const sample: AnalyticsSampleInput = {
        nodeId,
        capturedAt: new Date(),
        intervalSeconds: elapsedMs / 1000,
        platform: os.platform(),
        arch: os.arch(),
        nodeVersion: process.version,
        cpuCount: os.cpus().length,
        // Process CPU uses one logical core as 100%; multithreaded work can exceed 100%.
        processCpuPercent: serverMetric(Math.max(0, cpuMicros / (elapsedMs * 10))),
        hostCpuPercent: serverMetric(
          hostTotal > 0 ? Math.max(0, Math.min(100, (1 - hostIdle / hostTotal) * 100)) : NaN,
        ),
        processRssBytes: serverMetric(memory.rss),
        processHeapUsedBytes: serverMetric(memory.heapUsed),
        processHeapTotalBytes: serverMetric(memory.heapTotal),
        hostMemoryUsedBytes: serverMetric(Math.max(0, hostMemoryTotal - os.freemem())),
        hostMemoryTotalBytes: serverMetric(hostMemoryTotal),
        uptimeSeconds: serverMetric(process.uptime()),
        eventLoopLagMs: serverMetric(delay.mean / 1e6),
        eventLoopLagMaxMs: serverMetric(delay.max / 1e6),
        httpRequests: measured("activity") ? httpSummary.count : null,
        httpErrors: measured("activity") ? errors : null,
        httpLatencyMeanMs: measured("activity") ? httpSummary.mean : null,
        httpLatencyP95Ms: measured("activity") ? httpSummary.p95 : null,
        messagesCreated: measured("activity") ? activity.messagesCreated : null,
        usersCreated: measured("activity") ? activity.usersCreated : null,
        uploadsCreated: measured("activity") ? activity.uploadsCreated : null,
        reactionsCreated: measured("activity") ? activity.reactionsCreated : null,
        socketConnections: active("connections") ? connected : null,
        connectedUsers: active("connections") ? uniqueUsers.size : null,
        socketConnects: measured("connections") ? connects : null,
        socketDisconnects: measured("connections") ? disconnects : null,
        pingMeanMs: measured("connections") ? pingSummary.mean : null,
        pingP95Ms: measured("connections") ? pingSummary.p95 : null,
        pingMaxMs: measured("connections") ? pingSummary.max : null,
        pingSamples: measured("connections") ? pingSummary.count : null,
        regions: active("regions") ? [...regionCounts].map(([label, count]) => ({ label, count })) : null,
      };
      // a service being away leaves its figures out, not the whole sample
      const gauges = await options.readGauges?.().catch(() => ({}));
      resetCounters();
      delay.reset();
      await options.persistSample({ ...sample, ...gauges });
    } catch {
      // Drop unavailable intervals rather than misattribute them to the next minute.
      applySettings(undefined);
      resetCounters();
      lastSampleAt = performance.now();
      previousProcessCpu = process.cpuUsage();
      previousHostCpu = hostCpuTimes();
      warn();
    }
  }

  const ready = options
    .getSettings()
    .then((next) => {
      if (!stopped) applySettings(next);
    })
    .catch(warn);
  function sampleNow() {
    if (stopped) return Promise.resolve();
    if (!pending)
      pending = ready.then(collect).finally(() => {
        pending = undefined;
      });
    return pending;
  }
  const timer = setInterval(() => {
    void sampleNow();
  }, options.intervalMs ?? SAMPLE_INTERVAL_MS);
  timer.unref();
  const purgeTimer = setInterval(() => {
    if (purgePending || stopped || !options.purgeExpiredSamples) return;
    purgePending = true;
    void options
      .purgeExpiredSamples()
      .catch(warn)
      .finally(() => {
        purgePending = false;
      });
  }, 3_600_000);
  purgeTimer.unref();

  const collector: AnalyticsCollector = {
    middleware,
    ready,
    sampleNow,
    recordActivity(kind, count = 1, transaction) {
      if (!active("activity") || !Number.isSafeInteger(count) || count < 1) return;
      const record = () => {
        if (active("activity")) activity[kind] += count;
      };
      if (transaction) {
        const lineage = [transaction];
        while (transaction.parent) {
          transaction = transaction.parent;
          lineage.push(transaction);
        }
        transaction.afterCommit(() => {
          if (lineage.every((entry) => entry.finished !== "rollback")) record();
        });
      } else record();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearInterval(purgeTimer);
      delay.disable();
      io.off("connection", onConnection);
      for (const entry of [...sockets.values()]) entry.detach();
      resetCounters();
      collectors.delete(io);
    },
  };
  collectors.set(io, collector);
  return collector;
}

/** Count committed inserts without retaining any model instances or content. */
export function attachAnalyticsActivityHooks(models: Record<string, any>, collector: AnalyticsCollector): () => void {
  const hookName = `analytics:${randomUUID()}`;
  const pairs: [string, Activity][] = [
    ["Message", "messagesCreated"],
    ["User", "usersCreated"],
    ["Media", "uploadsCreated"],
    ["MessageReaction", "reactionsCreated"],
  ];
  for (const [name, metric] of pairs) {
    const model = models[name];
    if (!model) continue;
    model.addHook("afterCreate", hookName, (_instance: unknown, options: any) => {
      collector.recordActivity(metric, 1, options.transaction);
    });
    model.addHook("afterBulkCreate", hookName, (instances: unknown[], options: any) => {
      // Individual hooks already counted these. Upsert/ignored rows are not proven inserts.
      if (!options.individualHooks && !options.ignoreDuplicates && !options.updateOnDuplicate)
        collector.recordActivity(metric, instances.length, options.transaction);
    });
  }
  return () => {
    for (const [name] of pairs) {
      models[name]?.removeHook("afterCreate", hookName);
      models[name]?.removeHook("afterBulkCreate", hookName);
    }
  };
}
