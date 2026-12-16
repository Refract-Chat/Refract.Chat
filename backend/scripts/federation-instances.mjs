/**
 * Run several Refract instances side by side, federating with each other.
 *
 *   yarn instances                 # two instances, until Ctrl-C
 *   yarn instances --instances 3   # three
 *   yarn instances --web           # and a frontend dev server for each
 *   yarn instances --workers separate  # inbox and outbox in workers of their own, as in production
 *   yarn test:federation           # two instances, the two-instance suite, then stop
 *
 * Each instance gets its own working directory under .data/federation/<name>
 * (SQLite database, media, signing key, log), its own Redis database, ports
 * and BASE_DOMAIN, and a stand-in for LiveKit. Nothing is read from .env, and
 * no developer database or Redis database is touched. CI runs `--test` the
 * same way.
 *
 * Redis: FEDERATION_REDIS_URL (default redis://127.0.0.1:16389), a dedicated
 * Redis on a loopback port other than 6379, or the `redis` service in CI.
 * Instance n uses database 10 + n, flushed at start.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createWriteStream } from "node:fs";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareTestRedis } from "./test-redis.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const backendPath = path.resolve(path.dirname(scriptPath), "..");
const repoPath = path.resolve(backendPath, "..");
const require = createRequire(path.join(backendPath, "package.json"));
const MARKER = ".federation-isolated";
const ADMIN_PASSWORD = "federation-only-password";

// ==================== Seeding, run inside an instance's own directory ====================

if (process.argv.includes("--seed")) {
  if (process.env.NODE_ENV !== "e2e") throw new Error("instance fixtures require NODE_ENV=e2e");
  await access(path.join(process.cwd(), MARKER));
  const database = require(path.join(backendPath, "models"));
  const bcrypt = require("bcryptjs");
  try {
    const admin = await database.User.create({
      guid: `user:${process.env.BASE_DOMAIN}:${randomUUID()}`,
      username: "admin",
      instanceRole: "ADMIN",
      activeStatus: "offline",
    });
    await database.UserAuthMethod.create({
      userId: admin.id,
      method: "email",
      methodIdent: "admin@localhost",
      methodSecret: bcrypt.hashSync(ADMIN_PASSWORD, 10),
      emailVerified: true,
    });
    const settings = JSON.parse(process.env.FEDERATION_SEED_SETTINGS);
    await database.ConfigValue.bulkCreate(
      Object.entries(settings).map(([key, value]) => ({ key, value: JSON.stringify(value) })),
    );
  } finally {
    await database.sequelize.close();
  }
  process.exit(0);
}

// ==================== Options ====================

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] && !args[index + 1].startsWith("--") ? args[index + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const testMode = flag("test");
const withWeb = flag("web");
// "inline": the API server processes the inbox and outbox; "separate": -w inbox and -w outbox do
const queueWorkers = option("workers", "inline");
if (!["inline", "separate"].includes(queueWorkers)) throw new Error('--workers must be "inline" or "separate"');
const count = Number(option("instances", "2"));
const basePort = Number(option("base-port", "18800"));
const host = option("host", "127.0.0.1");
if (!Number.isInteger(count) || count < 2 || count > 6) throw new Error("--instances must be 2 to 6");
if (!Number.isInteger(basePort) || basePort < 1024 || basePort + (count - 1) * 10 + 5 > 65535) {
  throw new Error("--base-port must leave room for every instance's ports between 1024 and 65535");
}
if (!["127.0.0.1", "localhost"].includes(host)) throw new Error("--host must be a loopback hostname");
if (testMode && flag("keep-data")) throw new Error("--keep-data is only supported for interactive instances");

const redisBase = new URL(process.env.FEDERATION_REDIS_URL || "redis://127.0.0.1:16389");
const loopbackRedis =
  ["127.0.0.1", "localhost", "[::1]"].includes(redisBase.hostname) && redisBase.port && redisBase.port !== "6379";
const ciRedis =
  (process.env.CI === "true" || process.env.GITLAB_CI === "true") &&
  redisBase.hostname === "redis" &&
  redisBase.port === "6379";
if (redisBase.protocol !== "redis:" || (!loopbackRedis && !ciRedis) || redisBase.username || redisBase.password) {
  throw new Error(
    "FEDERATION_REDIS_URL must be a dedicated Redis on a loopback port other than 6379 (or the CI redis service)",
  );
}

const names = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
const instances = Array.from({ length: count }, (_, index) => {
  const port = basePort + index * 10;
  const webPort = port + 5;
  // with a frontend, the instance is known by the address people open, which proxies the rest
  const domain = withWeb ? `localhost:${webPort}` : `${host}:${port}`;
  return {
    name: names[index],
    port,
    webhookPort: port + 1,
    livekitPort: port + 2,
    webPort,
    domain,
    origin: `http://${domain}`,
    api: `http://${host}:${port}/api/v1`,
    livekitUrl: `ws://${host}:${port + 2}`,
    redisUrl: new URL(`/${10 + index}`, redisBase).href,
    runPath: path.join(backendPath, ".data", "federation", names[index]),
  };
});

// ==================== Running them ====================

const children = new Set();
const providers = [];
const logs = [];
const stopped = new AbortController();
let stopping = false;
let serviceFailure;
let shutdownPromise;

function stopAll(signal = "SIGTERM") {
  stopping = true;
  stopped.abort(serviceFailure || new Error("Federation harness stopped"));
  for (const child of children) child.kill(signal);
  for (const provider of providers) {
    provider.close();
    provider.closeAllConnections();
  }
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    void shutdown().then(() => process.exit(130));
  });
}

/** Run a child to completion. */
function run(command, commandArgs, options) {
  return new Promise((resolve, reject) => {
    stopped.signal.throwIfAborted();
    const child = spawn(command, commandArgs, { windowsHide: true, ...options });
    children.add(child);
    child.once("error", (error) => {
      children.delete(child);
      reject(error);
    });
    child.once("close", (code, signal) => {
      children.delete(child);
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(String(commandArgs[0] ?? command))} exited with ${signal || code}`));
    });
  });
}

function watchService(child, label, logPath) {
  children.add(child);
  child.once("close", () => children.delete(child));
  const failed = (error) => {
    if (stopping) return;
    serviceFailure = new Error(`${label} stopped: ${error}; see ${logPath}`);
    console.error(serviceFailure.message);
    process.exitCode = 1;
    stopAll();
  };
  child.once("error", (error) => failed(error.message));
  child.once("exit", (code, signal) => failed(signal || code));
}

function shutdown() {
  return (shutdownPromise ??= (async () => {
    stopAll();
    await Promise.all(
      [...children].map(
        (child) =>
          new Promise((resolve) => {
            let drainTimer;
            const timer = setTimeout(() => {
              child.kill("SIGKILL");
              // Usually close follows immediately. If the OS cannot reap it,
              // detach its pipes before ending the log rather than writing to
              // an already-ended stream during our final bounded shutdown.
              drainTimer = setTimeout(() => {
                for (const stream of [child.stdout, child.stderr]) {
                  stream?.unpipe();
                  stream?.destroy();
                }
                serviceFailure ||= new Error(`Child ${child.pid} did not close after forced shutdown`);
                console.error(serviceFailure.message);
                resolve();
              }, 1_000);
            }, 5_000);
            // close follows exit after piped logs have drained.
            child.once("close", () => {
              clearTimeout(timer);
              clearTimeout(drainTimer);
              resolve();
            });
          }),
      ),
    );
    await Promise.all(logs.map((log) => new Promise((resolve) => log.end(resolve))));
  })());
}

/** Lines from a child, to its log file and (prefixed) the console. */
function pipeOutput(child, log, label) {
  for (const stream of [child.stdout, child.stderr]) {
    stream.pipe(log, { end: false });
    if (!testMode) {
      let partial = "";
      stream.on("data", (chunk) => {
        const lines = (partial + chunk).split("\n");
        partial = lines.pop();
        for (const line of lines) process.stdout.write(`[${label}] ${line}\n`);
      });
    }
  }
}

/** A stand-in for LiveKit's server API: no rooms, no one in them, anything else refused. */
async function startVoiceProvider(port) {
  stopped.signal.throwIfAborted();
  const provider = createServer((request, response) => {
    const empty = {
      "/twirp/livekit.RoomService/ListRooms": { rooms: [] },
      "/twirp/livekit.RoomService/ListParticipants": { participants: [] },
    }[request.url];
    response.writeHead(request.method === "POST" && empty ? 200 : 501, { "Content-Type": "application/json" });
    response.end(JSON.stringify(empty ?? { code: "unimplemented", msg: "not available in local instances" }));
  });
  await new Promise((resolve, reject) => {
    provider.once("error", reject);
    provider.listen(port, host, resolve);
  });
  providers.push(provider);
  if (stopped.signal.aborted) {
    provider.close();
    provider.closeAllConnections();
    stopped.signal.throwIfAborted();
  }
}

function environmentFor(instance) {
  // Deliberately do not inherit application secrets or database/provider URLs.
  const env = {};
  for (const key of [
    "PATH",
    "Path",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
  ])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  return Object.assign(env, {
    // e2e: the in-memory search engine, and the SQLite path relative to the instance's directory
    NODE_ENV: "e2e",
    JWT_SECRET: `federation-${instance.name}-signing-key-not-for-production`,
    DOTENV_CONFIG_PATH: path.join(instance.runPath, "no-environment-file"),
    DATA_DIR: path.join(instance.runPath, "data"),
    FEDERATION_QUEUE_WORKERS: queueWorkers,
    SERVER_PORT: String(instance.port),
    SERVER_HOST: host,
    LIVEKIT_WEBHOOK_PORT: String(instance.webhookPort),
    BASE_DOMAIN: instance.domain,
    BASE_URL: instance.origin,
    CORS_ORIGIN_VALUE: withWeb ? `http://localhost:${instance.webPort}` : instance.origin,
    REDIS_URL: instance.redisUrl,
    LIVEKIT_PUBLIC_URL: instance.livekitUrl,
    LIVEKIT_API_URL: `http://${host}:${instance.livekitPort}`,
    LIVEKIT_API_KEY: `${instance.name}-key`,
    LIVEKIT_API_SECRET: `${instance.name}-livekit-secret-not-for-production`,
    LIVEKIT_WEBHOOK_API_KEY: `${instance.name}-webhook-key`,
    LIVEKIT_WEBHOOK_API_SECRET: `${instance.name}-webhook-secret-not-for-production`,
    LOG_LEVEL: process.env.FEDERATION_LOG_LEVEL || "warn",
  });
}

async function prepare(instance) {
  if (!flag("keep-data")) await rm(instance.runPath, { recursive: true, force: true });
  await mkdir(path.join(instance.runPath, ".data", "sqlite"), { recursive: true });
  await writeFile(path.join(instance.runPath, MARKER), "Federation test instance: SQLite, media and key.\n");
  const env = environmentFor(instance);

  await prepareTestRedis(instance.redisUrl, { flush: !flag("keep-data"), signal: stopped.signal });

  const quiet = { cwd: instance.runPath, env, stdio: testMode ? "ignore" : "inherit" };
  await run(
    process.execPath,
    [
      require.resolve("sequelize-cli/lib/sequelize"),
      "db:migrate",
      "--env",
      "e2e",
      "--config",
      path.join(backendPath, "config", "config.json"),
      "--migrations-path",
      path.join(backendPath, "migrations"),
    ],
    quiet,
  );
  // the instance's own settings, saved with its admin
  const settings = {
    "federation.enabled": true,
    // they talk over plain http on loopback addresses, which NODE_ENV=e2e allows
    "federation.allowedInstances": instances.map((other) => other.domain),
  };
  if (!flag("keep-data"))
    await run(process.execPath, [scriptPath, "--seed"], {
      ...quiet,
      env: { ...env, FEDERATION_SEED_SETTINGS: JSON.stringify(settings) },
    });
  return env;
}

async function waitFor(url, label, timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < until) {
    if (stopping) throw serviceFailure || new Error("stopped");
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      await response.body?.cancel();
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${label} did not come up at ${url} within ${timeoutMs}ms: ${lastError}`);
}

async function start(instance, env) {
  await startVoiceProvider(instance.livekitPort);
  stopped.signal.throwIfAborted();
  const logPath = path.join(instance.runPath, "server.log");
  const log = createWriteStream(logPath, { flags: "a" });
  logs.push(log);
  const workers = queueWorkers === "separate" ? ["server", "inbox", "outbox"] : ["server"];
  for (const worker of workers) {
    const child = spawn(
      process.execPath,
      ["--import", pathToFileURL(require.resolve("tsx")).href, path.join(backendPath, "src", "index.ts"), "-w", worker],
      { cwd: instance.runPath, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    watchService(child, `${instance.name} ${worker}`, logPath);
    pipeOutput(child, log, worker === "server" ? instance.name : `${instance.name}:${worker}`);
  }

  if (withWeb) {
    // vite itself rather than through yarn, so stopping this stops it too. A test
    // run serves the one build made before the instances start; interactive
    // instances keep dev servers, for reloads.
    const web = spawn(
      process.execPath,
      [
        path.join(repoPath, "frontend", "node_modules", "vite", "bin", "vite.js"),
        ...(testMode ? ["preview"] : []),
        "--host",
        "127.0.0.1",
        "--port",
        String(instance.webPort),
        "--strictPort",
      ],
      {
        cwd: path.join(repoPath, "frontend"),
        env: {
          ...process.env,
          REFRACT_PROXY_TARGET: `http://${host}:${instance.port}`,
          REFRACT_VITE_CACHE_DIR: path.join(instance.runPath, ".vite"),
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    watchService(web, `${instance.name} web`, logPath);
    pipeOutput(web, log, `${instance.name}:web`);
  }

  await waitFor(`http://${host}:${instance.port}/.well-known/refract.json`, instance.name);
  if (withWeb) await waitFor(`http://localhost:${instance.webPort}/.well-known/refract.json`, `${instance.name} web`);
}

async function tail(file, lines = 60) {
  try {
    return (await readFile(file, "utf8")).split("\n").slice(-lines).join("\n");
  } catch {
    return "(no log)";
  }
}

// ==================== Main ====================

try {
  // one production build for every instance's frontend, unless ready.sh already made it
  if (testMode && withWeb && !process.env.REFRACT_PREBUILT)
    await run(process.execPath, [path.join(repoPath, "frontend", "node_modules", "vite", "bin", "vite.js"), "build"], {
      cwd: path.join(repoPath, "frontend"),
      stdio: "inherit",
    });
  const environments = [];
  for (const instance of instances) environments.push(await prepare(instance));
  await Promise.all(instances.map((instance, index) => start(instance, environments[index])));

  const described = instances.map(({ name, domain, origin, api, livekitUrl, runPath, webPort }) => ({
    name,
    domain,
    origin,
    api,
    livekitUrl,
    runPath,
    ...(withWeb ? { web: `http://localhost:${webPort}` } : {}),
  }));

  if (testMode) {
    let failed = false;
    try {
      await run(
        process.execPath,
        [
          require.resolve("mocha/bin/mocha.js"),
          "--no-config",
          "--require",
          "tsx/cjs",
          "--timeout",
          "60000",
          "--bail",
          "--exit",
          "tests-federation/**/*.test.ts",
        ],
        {
          cwd: backendPath,
          env: { ...process.env, FEDERATION_INSTANCES: JSON.stringify(described) },
          stdio: "inherit",
        },
      );
      if (withWeb) {
        await run(
          process.execPath,
          [
            path.join(repoPath, "frontend", "node_modules", "@playwright", "test", "cli.js"),
            "test",
            "--config",
            "playwright.federation.config.ts",
          ],
          {
            cwd: path.join(repoPath, "frontend"),
            env: { ...process.env, FEDERATION_INSTANCES: JSON.stringify(described) },
            stdio: "inherit",
          },
        );
      }
    } catch (error) {
      failed = true;
      console.error(error instanceof Error ? error.message : error);
      for (const instance of instances) {
        console.error(`\n----- ${instance.name} (${instance.domain}): last lines of server.log -----`);
        console.error(await tail(path.join(instance.runPath, "server.log")));
      }
    }
    await shutdown();
    process.exit(failed || serviceFailure ? 1 : 0);
  }

  console.log("\nFederating instances are up:\n");
  for (const instance of described) {
    console.log(`  ${instance.name.padEnd(8)} ${instance.domain.padEnd(22)} API ${instance.api}`);
    if (instance.web) console.log(`  ${"".padEnd(8)} open ${instance.web} and use it as the server address`);
  }
  console.log(`\n  each has admin@localhost / ${ADMIN_PASSWORD}; register more freely`);
  console.log(`  address people as username@<domain>, e.g. admin@${instances[1].domain}`);
  console.log(`  data and logs: ${path.join(backendPath, ".data", "federation")}\n  Ctrl-C stops them all.\n`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  await shutdown();
  process.exit(1);
}
