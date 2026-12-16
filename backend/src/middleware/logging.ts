import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { format, inspect } from "node:util";
import type { NextFunction, Request, Response } from "express";

import { LOG_FORMAT, LOG_LEVEL } from "../lib/const";
import redisStorage from "../redis/redis";

/**
 * The server's log: one line per entry, as JSON in production so whatever hosts the instance can split it by
 * process and level, and read as text in development (LOG_FORMAT). Each entry carries the process that wrote
 * it and what it was doing (the request, the federation job), so lines from the image's several processes can
 * be told apart and followed.
 *
 *   {"time":"…","level":"error","proc":"inbox:2","msg":"…","job":"17","peer":"chat.example.org","err":{"name":"TypeError","message":"…","stack":"…"}}
 */
type Level = "debug" | "info" | "warn" | "error" | "fatal";
const RANK: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40, fatal: 50 };
const threshold = RANK[LOG_LEVEL as Level] ?? RANK.warn;
const json = LOG_FORMAT === "json";

let proc = "cli";
const context = new AsyncLocalStorage<Record<string, unknown>>();

/** Name this process in every entry: pm2's name and id (inbox:2) when pm2 runs it, else what it runs. */
export function setLogProcess(worker: string) {
  proc = process.env.pm_id !== undefined ? `${process.env.name ?? worker}:${process.env.pm_id}` : worker;
}

/** Run `work` with `fields` on every entry it logs, however deep and however async. */
export function withLogContext<T>(fields: Record<string, unknown>, work: () => T): T {
  return context.run({ ...context.getStore(), ...fields }, work);
}

const serializeError = (error: Error & { code?: unknown; cause?: unknown }): Record<string, unknown> => ({
  name: error.name,
  message: error.message,
  ...(error.code !== undefined ? { code: error.code } : {}),
  stack: error.stack,
  ...(error.cause instanceof Error ? { cause: serializeError(error.cause) } : {}),
});

// errors anywhere in an entry keep their message and stack, which JSON.stringify would drop
const replacer = (_key: string, value: unknown) =>
  value instanceof Error ? serializeError(value) : typeof value === "bigint" ? value.toString() : value;

/**
 * An entry from a message and whatever came with it, in any of the ways the code passes it: an Error goes in
 * `err`, plain objects' fields are added, anything else is appended to the message.
 */
function entry(level: Level, message: unknown, extra: unknown[]) {
  const fields: Record<string, unknown> = {};
  const text = [typeof message === "string" ? message : inspect(message)];
  for (const item of extra) {
    if (item instanceof Error) fields.err ??= item;
    else if (item && typeof item === "object" && !Array.isArray(item)) Object.assign(fields, item);
    else if (item !== undefined) text.push(typeof item === "string" ? item : inspect(item));
  }
  // these first, and never replaced by a field of the same name
  const core = { time: new Date().toISOString(), level, proc, msg: text.join(" ") };
  return Object.assign({ ...core, ...context.getStore(), ...fields }, core);
}

function pretty(line: Record<string, unknown>) {
  const { time, level, proc: from, msg, err, ...rest } = line;
  const fields = Object.entries(rest)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value, replacer)}`)
    .join(" ");
  const stack = err instanceof Error ? `\n${err.stack}` : err ? `\n${inspect(err)}` : "";
  return `${time} ${String(level).toUpperCase()} [${from}] ${msg}${fields ? ` ${fields}` : ""}${stack}`;
}

function write(level: Level, message: unknown, extra: unknown[]) {
  if (RANK[level] < threshold && level !== "fatal") return;
  const line = entry(level, message, extra);
  let text: string;
  try {
    text = json ? JSON.stringify(line, replacer) : pretty(line);
  } catch {
    // circular, say: still logged, as text
    text = json ? JSON.stringify({ ...line, msg: `${line.msg} ${inspect(extra)}` }, replacer) : inspect(line);
  }
  process.stdout.write(`${text}\n`);
}

interface AppLoggerOptions {
  service?: string;
  metadata?: any;
  requestContext?: {
    path?: string;
    method?: string;
    userId?: number;
  };
}

/** Errors also go to Redis, for the admin's error tracking. Never fails the caller. */
async function trackError(error: any, options?: AppLoggerOptions) {
  try {
    await redisStorage.tracking.trackError({
      timestamp: Date.now(),
      errorClass: error?.constructor?.name || "UnknownError",
      severity: "error" as const,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack || "" : "",
      service: options?.service,
      metadata: options?.metadata,
      requestContext: options?.requestContext,
    });
  } catch (failure) {
    if (process.env.DEBUG_ERROR_TRACKING) write("warn", "[error tracking] failed to persist error to redis", [failure]);
  }
}

export const appLogger = {
  log: (message: unknown, ...extra: unknown[]) => write("info", message, extra),
  info: (message: unknown, ...extra: unknown[]) => write("info", message, extra),
  warn: (message: unknown, ...extra: unknown[]) => write("warn", message, extra),
  debug: (message: unknown, ...extra: unknown[]) => write("debug", message, extra),
  /** error(message), error(message, error), error(message, error, options) or error(message, options) */
  error: (message: unknown, errorOrOptions?: any, optionsOverride?: AppLoggerOptions) => {
    const options =
      optionsOverride ||
      (typeof errorOrOptions === "object" && !(errorOrOptions instanceof Error) ? errorOrOptions : undefined);
    write("error", message, [errorOrOptions, optionsOverride]);
    return trackError(errorOrOptions, options);
  },
  fatal: (message: unknown, ...extra: unknown[]) => write("fatal", message, extra),
};

/**
 * Send console output through the log as well, in the server's processes, so every line has a level and a
 * process. Not for the CLI, whose output is for whoever runs it.
 */
export function captureConsole() {
  const to =
    (level: Level) =>
    (...args: unknown[]) => {
      const error = args.find((arg) => arg instanceof Error);
      write(level, format(...args.filter((arg) => arg !== error)), error ? [error] : []);
    };
  console.log = to("info");
  console.info = to("info");
  console.warn = to("warn");
  console.error = to("error");
  console.debug = to("debug");
}

/**
 * A crash is logged with its stack, in the log's format, before the process ends (pm2 starts it again):
 * otherwise Node prints it as text that names no process.
 */
export function logCrashes() {
  process.on("uncaughtException", (error) => {
    write("fatal", "uncaught exception", [error]);
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    write("fatal", "unhandled promise rejection", [reason instanceof Error ? reason : { reason }]);
    process.exit(1);
  });
}

/** Each request: an id and what it is on every entry logged while it is handled; logged itself once done. */
export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const started = Date.now();
  const id = randomBytes(4).toString("hex");
  res.on("finish", () => {
    const level = res.statusCode >= 500 ? "warn" : "debug";
    write(level, `${req.method} ${req.baseUrl}${req.path} ${res.statusCode}`, [
      { status: res.statusCode, ms: Date.now() - started, ip: (req as any).clientIp },
    ]);
  });
  withLogContext({ req: id, method: req.method, path: `${req.baseUrl}${req.path}` }, next);
}

export function errorLogger(err: unknown, req: Request, res: Response, next: NextFunction) {
  write("error", `${req.method} ${req.baseUrl}${req.path} failed`, [err instanceof Error ? err : { err }]);
  next(err);
}
