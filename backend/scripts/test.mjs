import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, globSync, readFileSync, statSync, watch } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(cwd);
const standalone = new Set(JSON.parse(readFileSync("tests/standalone.json", "utf8")));
let jobs = Number(process.env.TEST_JOBS || 2);
let shard = [1, 1];
let list = false;
let watching = false;
let reporter = "dot";
const patterns = [];
const mochaArgs = [];
const valueOptions = new Set([
  "--grep",
  "-g",
  "--fgrep",
  "-f",
  "--reporter-options",
  "--reporter-option",
  "-O",
  "--timeout",
  "-t",
  "--require",
  "-r",
  "--slow",
  "-s",
  "--ui",
  "-u",
  "--retries",
]);
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const [option, inline] = args[i].split(/=(.*)/s);
  const value = () => inline ?? args[++i];
  if (option === "--jobs" || option === "-j") jobs = Number(value());
  else if (option === "--shard") shard = value().split("/").map(Number);
  else if (option === "--list") list = true;
  else if (option === "--watch" || option === "-w") watching = true;
  else if (option === "--parallel") throw new Error("Use --jobs; Mocha --parallel would share a worker's Redis.");
  else if (option === "--reporter" || option === "-R") reporter = value();
  else if (valueOptions.has(option)) mochaArgs.push(option, value());
  else if (!args[i].startsWith("-")) patterns.push(args[i]);
  else mochaArgs.push(args[i]);
}
if (!Number.isInteger(jobs) || jobs < 1 || jobs > 16) throw new Error("--jobs must be between 1 and 16");
if (shard.length !== 2 || shard.some((n) => !Number.isInteger(n) || n < 1) || shard[0] > shard[1])
  throw new Error("--shard must be INDEX/TOTAL, starting at 1");

const nativeRedis =
  spawnSync(process.env.TEST_REDIS_BINARY || "redis-server", ["--version"], {
    windowsHide: true,
    stdio: "ignore",
  }).status === 0;
// Without redis-server, use the Redis service already running (redis_test in
// docker-compose.yaml). Workers flush their database and Redis pub/sub ignores
// database numbers, so one service holds one worker.
const sharedRedis = nativeRedis ? null : process.env.TEST_REDIS_URL || "redis://127.0.0.1:16389/0";
if (sharedRedis && jobs > 1) {
  console.log(`[backend] redis-server not found: one worker against ${sharedRedis}`);
  jobs = 1;
}

const files = [...new Set(globSync(patterns.length ? patterns : ["tests/**/*.test.ts"]))]
  .map((file) => file.replaceAll("\\", "/"))
  .sort()
  .filter((_, index) => index % shard[1] === shard[0] - 1);
if (!files.length) throw new Error("No test files matched this selection/shard");
// File size is a cheap stable estimate; put large suites on different workers.
const groups = Array.from({ length: Math.min(jobs, files.length) }, () => ({ files: [], size: 0 }));
for (const file of [...files].sort((a, b) => statSync(b).size - statSync(a).size || a.localeCompare(b))) {
  const group = groups.reduce((least, next) => (next.size < least.size ? next : least));
  group.files.push(file);
  group.size += statSync(file).size;
}
if (list) {
  groups.forEach((group, index) => console.log(`Worker ${index + 1}:\n${group.files.sort().join("\n")}`));
  process.exit(0);
}

if (watching) {
  // Watch the application, not just this parent's imports: Mocha runs in children.
  let current;
  let rerun = true;
  let stopped = false;
  const launch = () => {
    if (stopped || current || !rerun) return;
    rerun = false;
    current = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), ...args.filter((arg) => !["--watch", "-w"].includes(arg))],
      {
        cwd,
        stdio: ["inherit", "inherit", "inherit", "ipc"],
        windowsHide: true,
      },
    );
    current.once("exit", () => {
      current = undefined;
      launch();
    });
  };
  const watchers = ["src", "tests", "models", "migrations", "scripts"].map((directory) =>
    watch(directory, { recursive: true }, () => {
      rerun = true;
      if (current?.connected) current.send("stop", () => {});
      else launch();
    }),
  );
  const close = () => {
    stopped = true;
    watchers.forEach((watcher) => watcher.close());
    if (current?.connected) current.send("stop", () => {});
    if (process.connected) process.disconnect();
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  process.on("message", (message) => {
    if (message === "stop") close();
  });
  launch();
  await new Promise((resolve) => process.once("beforeExit", resolve));
  process.exit(0);
}

const runDir = await mkdtemp(path.join(tmpdir(), "refract-tests-"));
const runId = path.basename(runDir).toLowerCase();
const children = new Set();
let interrupted = false;
let executedTests = 0;
const stop = () => {
  interrupted = true;
  for (const child of children) child.kill("SIGTERM");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
process.on("message", (message) => {
  if (message === "stop") stop();
});
async function startRedis(directory) {
  // No containers started here: a new container's network interface makes a
  // browser running alongside (the e2e suite) abort its requests.
  if (sharedRedis) return { url: sharedRedis, close: async () => {} };
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const child = spawn(
    process.env.TEST_REDIS_BINARY || "redis-server",
    [
      "--bind",
      "127.0.0.1",
      "--port",
      String(port),
      "--save",
      "",
      "--appendonly",
      "no",
      "--databases",
      "1",
      "--dir",
      directory,
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  children.add(child);
  const exited = once(child, "exit");
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Redis did not start within 10 seconds")), 10_000);
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
      if (output.includes("Ready to accept connections")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.stderr.on("data", (data) => (output += data));
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    exited.then(() => {
      clearTimeout(timeout);
      reject(new Error(`Redis stopped during startup: ${output}`));
    });
  });
  return {
    url: `redis://127.0.0.1:${port}/0`,
    close: async () => {
      child.kill("SIGTERM");
      await exited;
      children.delete(child);
    },
  };
}

async function workerEnvironment(id, directory) {
  // Separate buckets also isolate bucket-policy assertions and cleanup.
  const bucket = `${runId}-${id}`;
  return {
    ...process.env,
    DATA_DIR: directory,
    TEST_MEDIA_BUCKET: bucket,
    TEST_SETTINGS_ENV_PATH: path.join(directory, "settings.env"),
    TEST_MEILI_INDEX_PREFIX: `${runId}_${id}_`,
    // Standalone tests must never discover a developer's Redis through .env.
    TEST_REDIS_URL: "redis://127.0.0.1:1/0",
  };
}

async function runMocha(id, kind, selected, directory, env) {
  if (!selected.length) return true;
  if (interrupted) return false;
  const label = `shard${shard[0]}-worker${id}-${kind}`;
  const output = path.join(directory, `${kind}.log`);
  const log = createWriteStream(output);
  const forwarded = mochaArgs.map((arg) =>
    arg.replace(/\boutput=([^,]+)/g, (_, filename) => {
      const extension = path.extname(filename);
      return `output=${filename.slice(0, -extension.length)}-${label}${extension}`;
    }),
  );
  const commandArgs = [
    "node_modules/mocha/bin/mocha.js",
    "--no-config",
    "--require",
    "./.mocharc.js",
    "--require",
    "tsx/cjs",
  ];
  if (kind === "integration") commandArgs.push("--require", "./tests/.mocharc.rootHooks.ts");
  commandArgs.push(
    "--timeout",
    "15000",
    "--exit",
    "--reporter",
    "./tests/result-reporter.cjs",
    ...forwarded,
    ...selected.sort(),
  );
  console.log(
    `[backend ${label}] ${selected.length} files${kind === "integration" ? `, isolated Redis ${env.TEST_REDIS_URL}` : ", no application hooks"}`,
  );
  const child = spawn(process.execPath, commandArgs, {
    cwd,
    env: { ...env, TEST_REPORTER: reporter, TEST_RESULT_PATH: path.join(directory, `${kind}.json`) },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const [code] = await once(child, "close");
  children.delete(child);
  log.end();
  await once(log, "finish");
  const result = await readFile(path.join(directory, `${kind}.json`), "utf8")
    .then(JSON.parse)
    .catch(() => null);
  if (result) executedTests += result.tests - result.pending;
  if (code !== 0) {
    const details = result?.errors?.length
      ? result.errors.map(({ title, stack }) => `${title}\n${stack}`).join("\n\n")
      : (await readFile(output, "utf8")).slice(-16_000);
    console.error(`[backend ${label}] FAILED\n${details}\nFull log: ${output}`);
    return false;
  }
  if (!result) throw new Error(`Mocha produced no result for ${label}; see ${output}`);
  console.log(`[backend ${label}] completed`);
  return true;
}

let succeeded = false;
try {
  const results = await Promise.allSettled(
    groups.map(async (group, index) => {
      const id = index + 1;
      const directory = path.join(runDir, String(id));
      await mkdir(directory);
      const env = await workerEnvironment(id, directory);
      const pure = group.files.filter((file) => standalone.has(file));
      const integration = group.files.filter((file) => !standalone.has(file));
      const pureOk = await runMocha(id, "standalone", pure, directory, env);
      if (!integration.length || interrupted) return pureOk && !interrupted;
      const redis = await startRedis(directory);
      try {
        return (
          (await runMocha(id, "integration", integration, directory, { ...env, TEST_REDIS_URL: redis.url })) && pureOk
        );
      } finally {
        await redis.close();
      }
    }),
  );
  for (const result of results) if (result.status === "rejected") console.error(result.reason);
  succeeded = results.every((result) => result.status === "fulfilled" && result.value) && !interrupted;
  if (executedTests === 0) {
    console.error("No tests executed. Check the file selection and --grep filter.");
    succeeded = false;
  }
} finally {
  for (const child of children) child.kill("SIGTERM");
  if (succeeded) await rm(runDir, { recursive: true, force: true });
  else console.error(`Failure logs: ${runDir}`);
}
process.exitCode = succeeded ? 0 : 1;
if (process.connected) process.disconnect();
