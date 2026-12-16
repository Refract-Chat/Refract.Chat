import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareTestRedis } from "./test-redis.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const backendPath = path.resolve(path.dirname(scriptPath), "..");
const require = createRequire(path.join(backendPath, "package.json"));

// Seed only the isolated database made by this runner. This branch is invoked
// in a child with a clean environment before the real application is started.
if (process.argv.includes("--seed")) {
  if (process.env.NODE_ENV !== "e2e") throw new Error("E2E fixtures require NODE_ENV=e2e");
  await access(path.join(process.cwd(), ".e2e-isolated"));
  const database = require(path.join(backendPath, "models"));
  const bcrypt = require("bcryptjs");
  try {
    const admin = await database.User.create({
      guid: `user:${process.env.BASE_DOMAIN}:${randomUUID()}`,
      username: "admin",
      instanceRole: "ADMIN",
      preferences: JSON.stringify({ theme: "dark", notifications: false }),
      statusMessage: "Looking after things...",
      activeStatus: "offline",
    });
    await database.UserAuthMethod.create({
      userId: admin.id,
      method: "email",
      methodIdent: "admin@localhost",
      methodSecret: bcrypt.hashSync("e2e-only-password", 10),
      emailVerified: true,
    });
  } finally {
    await database.sequelize.close();
  }
} else {
  const redisUrl = new URL(process.env.E2E_REDIS_URL || "redis://127.0.0.1:16389/4");
  const localTestRedis =
    ["127.0.0.1", "localhost", "[::1]"].includes(redisUrl.hostname) && redisUrl.port && redisUrl.port !== "6379";
  const ciTestRedis =
    (process.env.CI === "true" || process.env.GITLAB_CI === "true") &&
    redisUrl.hostname === "redis" &&
    redisUrl.port === "6379";
  if (
    redisUrl.protocol !== "redis:" ||
    (!localTestRedis && !ciTestRedis) ||
    redisUrl.pathname !== "/4" ||
    redisUrl.username ||
    redisUrl.password
  )
    throw new Error("E2E_REDIS_URL must use a dedicated loopback Redis port and database 4");

  const runsPath = path.join(backendPath, ".data", "e2e");
  await mkdir(runsPath, { recursive: true });
  const runPath = await mkdtemp(path.join(runsPath, "run-"));
  await mkdir(path.join(runPath, ".data", "sqlite"), { recursive: true });
  await writeFile(path.join(runPath, ".e2e-isolated"), "Test-only SQLite and media storage.\n");

  // Reconciliation talks only to this fixture; unexpected provider operations
  // fail explicitly. These login/server tests do not exercise a voice provider.
  const provider = createServer((request, response) => {
    const listRooms = request.method === "POST" && request.url === "/twirp/livekit.RoomService/ListRooms";
    response.writeHead(listRooms ? 200 : 501, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify(listRooms ? { rooms: [] } : { code: "unimplemented", msg: "Unexpected E2E voice operation" }),
    );
  });
  await new Promise((resolve, reject) => {
    provider.once("error", reject);
    provider.listen(0, "127.0.0.1", resolve);
  });
  const providerPort = provider.address().port;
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
  Object.assign(env, {
    NODE_ENV: "e2e",
    JWT_SECRET: "isolated-e2e-signing-key-not-for-production",
    DOTENV_CONFIG_PATH: path.join(runPath, "no-environment-file"),
    DATA_DIR: path.join(runPath, "data"),
    SERVER_PORT: "18778",
    SERVER_HOST: "127.0.0.1",
    LIVEKIT_WEBHOOK_PORT: "18779",
    BASE_DOMAIN: "127.0.0.1:13101",
    BASE_URL: "http://127.0.0.1:13101",
    CORS_ORIGIN_VALUE: "http://127.0.0.1:13101",
    REDIS_URL: redisUrl.href,
    LIVEKIT_PUBLIC_URL: `http://127.0.0.1:${providerPort}`,
    LIVEKIT_API_KEY: "e2e-key",
    LIVEKIT_API_SECRET: "e2e-secret-not-for-production",
    LIVEKIT_WEBHOOK_API_KEY: "e2e-webhook-key",
    LIVEKIT_WEBHOOK_API_SECRET: "e2e-webhook-secret-not-for-production",
    LOG_LEVEL: "warn",
  });

  let child;
  const stopped = new AbortController();
  const run = (args) =>
    new Promise((resolve, reject) => {
      stopped.signal.throwIfAborted();
      child = spawn(process.execPath, args, { cwd: runPath, env, stdio: "inherit", windowsHide: true });
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        child = undefined;
        if (code === 0) resolve();
        else reject(new Error(`E2E child exited with ${signal || code}`));
      });
    });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      stopped.abort(new Error(`E2E setup stopped by ${signal}`));
      child?.kill(signal);
      provider.close();
      provider.closeAllConnections();
    });
  }
  try {
    // Database 4 is reserved for this suite, including its permission caches.
    // The URL guard above rules out normal developer/production Redis targets.
    await prepareTestRedis(redisUrl.href, { signal: stopped.signal });
    // config.json's e2e SQLite path is relative to the unique child cwd. The
    // normal migrations run without touching any developer database or config.
    await run([
      require.resolve("sequelize-cli/lib/sequelize"),
      "db:migrate",
      "--env",
      "e2e",
      "--config",
      path.join(backendPath, "config", "config.json"),
      "--migrations-path",
      path.join(backendPath, "migrations"),
    ]);
    await run([scriptPath, "--seed"]);
    // Load TS in the child itself. The tsx CLI spawns a grandchild which can
    // survive harness shutdown on Windows and keep the next run's ports busy.
    await run([
      "--import",
      pathToFileURL(require.resolve("tsx")).href,
      path.join(backendPath, "src", "index.ts"),
      "-w",
      "server",
    ]);
  } finally {
    provider.close();
    provider.closeAllConnections();
  }
}
