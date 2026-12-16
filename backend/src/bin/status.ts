import { execFile } from "node:child_process";
import http from "node:http";
import type { IInstanceProcess, IInstanceStatus } from "@refract-chat/sdk";

import { SERVER_PORT, STATUS_PORT } from "../lib/const";

const PM2_TIMEOUT_MS = 5000;
const READY_TIMEOUT_MS = 3000;

/** `pm2 jlist`'s output as processes. pm2 may print a warning before the JSON, so it starts at the first `[`. */
export function parsePm2List(output: string): IInstanceProcess[] {
  const list = JSON.parse(output.slice(output.indexOf("[")));
  if (!Array.isArray(list)) throw new Error("pm2 jlist did not return a list");
  return list.map((entry) => {
    const env = entry.pm2_env ?? {};
    const online = env.status === "online";
    return {
      name: String(entry.name),
      pmId: Number(entry.pm_id),
      status: String(env.status ?? "unknown"),
      restarts: Number(env.restart_time) || 0,
      uptimeMs: online && env.pm_uptime ? Math.max(0, Date.now() - Number(env.pm_uptime)) : null,
      memoryBytes: online ? (entry.monit?.memory ?? null) : null,
      cpuPercent: online ? (entry.monit?.cpu ?? null) : null,
    };
  });
}

function readProcesses(): Promise<IInstanceProcess[]> {
  return new Promise((resolve, reject) =>
    execFile("pm2", ["jlist"], { timeout: PM2_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(error);
      try {
        resolve(parsePm2List(stdout));
      } catch (parseError) {
        reject(parseError);
      }
    }),
  );
}

async function readReady(): Promise<IInstanceStatus["ready"]> {
  try {
    const response = await fetch(`http://127.0.0.1:${SERVER_PORT}/health/ready`, {
      signal: AbortSignal.timeout(READY_TIMEOUT_MS),
    });
    return { ok: response.ok, error: response.ok ? null : `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function readStatus(): Promise<IInstanceStatus> {
  const [processes, ready] = await Promise.all([
    readProcesses().then(
      (list) => ({ list, error: null }),
      (error) => ({ list: null, error: error instanceof Error ? error.message : String(error) }),
    ),
    readReady(),
  ]);
  return { at: new Date().toISOString(), processes: processes.list, processesError: processes.error, ready };
}

/**
 * The instance's own status for whatever hosts it, on loopback inside the container. A process of its own,
 * started before the database and Redis, so it answers while the web server is down or hung.
 */
export function startStatusServer() {
  const server = http.createServer((request, response) => {
    if (request.method !== "GET" || request.url !== "/status") {
      response.writeHead(404).end();
      return;
    }
    readStatus().then(
      (status) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(status)),
      () => response.writeHead(500).end(),
    );
  });
  server.listen(STATUS_PORT, "127.0.0.1", () => console.info(`Status on 127.0.0.1:${STATUS_PORT}`));
}
