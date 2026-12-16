import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const backendPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(backendPath, "package.json"));
const host = process.env.MIGRATION_TEST_HOST;
const port = Number(process.env.MIGRATION_TEST_PORT || 3306);
assert.ok(
  Number.isInteger(port) &&
    port <= 65535 &&
    ((host === "mariadb-migrations" && port === 3306) ||
      (["127.0.0.1", "localhost"].includes(host) && port > 1024 && port !== 3306)),
  "Use the dedicated migration-test MariaDB service or a dedicated loopback port other than 3306",
);
const redisUrl = new URL(process.env.CALENDAR_TEST_REDIS_URL || "invalid:");
assert.ok(
  redisUrl.protocol === "redis:" &&
    !redisUrl.username &&
    !redisUrl.password &&
    redisUrl.pathname === "/0" &&
    ((redisUrl.hostname === "redis-calendar" && redisUrl.port === "6379") ||
      (["127.0.0.1", "localhost"].includes(redisUrl.hostname) &&
        Number(redisUrl.port) > 1024 &&
        redisUrl.port !== "6379")),
  "CALENDAR_TEST_REDIS_URL must use dedicated redis-calendar:6379/0 or a dedicated loopback port other than 6379",
);

const runPath = await mkdtemp(path.join(tmpdir(), "refract-calendar-concurrency-"));
const originalDirectory = process.cwd();
const schema = `calendar_concurrency_${randomUUID().replaceAll("-", "")}`;
const databaseUrl = `mariadb://root:migration-test-only@${host}:${port}/${schema}`;
const envPath = path.join(runPath, "empty.env");
const systemEnvironment = new Set(["path", "systemroot", "windir", "temp", "tmp", "tmpdir", "pathext"]);
// Services and migrations must never pick up operator credentials, configuration or provider URLs.
for (const key of Object.keys(process.env)) if (!systemEnvironment.has(key.toLowerCase())) delete process.env[key];
Object.assign(process.env, {
  NODE_ENV: "production",
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl.href,
  BASE_DOMAIN: "calendar-concurrency.example.test",
  DOTENV_CONFIG_PATH: envPath,
  DATA_DIR: path.join(runPath, "data"),
  JWT_SECRET: "isolated-calendar-concurrency-test-only",
  LOG_LEVEL: "error",
});
await writeFile(envPath, "");
process.chdir(runPath);

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

let admin;
let ownsSchema = false;
let database;
let redis;
try {
  const mariadb = require("mariadb");
  const deadline = Date.now() + 30_000;
  while (!admin) {
    try {
      admin = await mariadb.createConnection({ host, port, user: "root", password: "migration-test-only" });
    } catch (error) {
      if (Date.now() > deadline)
        throw new Error("Dedicated migration-test MariaDB did not become ready", { cause: error });
      await delay(250);
    }
  }
  const [version] = await admin.query("SELECT VERSION() AS version");
  assert.match(version.version, /^10\.6\.11(?:-|$)/);
  await admin.query(`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  ownsSchema = true;
  const migration = spawnSync(
    process.execPath,
    [
      require.resolve("sequelize-cli/lib/sequelize"),
      "db:migrate",
      "--env",
      "production",
      "--config",
      path.join(backendPath, "config/config.json"),
      "--migrations-path",
      path.join(backendPath, "migrations"),
    ],
    { cwd: runPath, env: process.env, encoding: "utf8", timeout: 180_000 },
  );
  assert.equal(migration.status, 0, migration.error?.message || migration.stderr || migration.stdout);

  require("tsx/cjs");
  database = require(path.join(backendPath, "models"));
  const service = (name) => require(path.join(backendPath, `src/services/${name}.ts`)).default;
  const CalendarService = service("calendar");
  const ChannelService = service("channel");
  const SocketService = service("socket");
  require(path.join(backendPath, "src/lib/config.ts")).default.initialize();
  redis = require(path.join(backendPath, "src/redis/redis.ts")).default;
  await redis.connect();
  // Exercise real transactions, validation, permissions and cleanup. Only external delivery is stubbed.
  SocketService.emitToServer = async () => {};
  SocketService.emitToUser = async () => {};
  service("livekitRoom").prepareChannelDeletion = async () => async () => {};
  service("messageSearchIndex").removeChannel = async () => {};
  service("media").purgeRemoved = async () => {};
  const { ChannelType, combineChannelPermissions } = require("@refract-chat/sdk");
  const guid = (kind) => `${kind}:calendar-concurrency.example.test:${randomUUID()}`;
  const owner = await database.User.create({ guid: guid("user"), username: "owner", instanceRole: "USER" });
  const attendee = await database.User.create({ guid: guid("user"), username: "attendee", instanceRole: "USER" });
  const server = await database.Server.create({
    guid: guid("server"),
    name: "Calendar concurrency",
    createdBy: owner.id,
    config: JSON.stringify({ calendarsEnabled: true }),
  });
  await database.ServerMember.create({ serverId: server.id, userId: owner.id });
  const member = await database.ServerMember.create({ serverId: server.id, userId: attendee.id });
  const role = await database.ServerRole.create({
    guid: guid("role"),
    serverId: server.id,
    name: "Member",
    defaultChannelPermissionMask: combineChannelPermissions("view_channel").toString(16),
  });
  await database.ServerMemberRole.create({
    serverId: server.id,
    userId: attendee.id,
    serverMemberId: member.id,
    roleId: role.id,
  });

  for (const action of ["create", "edit"]) {
    const channel = await database.Channel.create({
      guid: guid("channel"),
      name: "Delete during calendar save",
      type: ChannelType.SERVER_TEXT,
      serverId: server.id,
      createdBy: owner.id,
    });
    const details = {
      name: `${action} race`,
      startsAt: "2027-01-01T12:00:00.000Z",
      endsAt: "2027-01-01T13:00:00.000Z",
    };
    const existing = action === "edit" ? await CalendarService.save(server.id, owner.id, details) : null;
    const validated = deferred();
    const resume = deferred();
    const blocked = deferred();
    const originalValidate = CalendarService.validate;
    const originalSet = redis.client.set;
    CalendarService.validate = async (...args) => {
      const values = await originalValidate.apply(CalendarService, args);
      validated.resolve();
      await resume.promise;
      return values;
    };
    let save;
    let deletion;
    let timeout;
    try {
      save = CalendarService.save(
        server.id,
        owner.id,
        { ...details, channelId: channel.id, attendeeIds: [owner.id, attendee.id] },
        existing?.id,
      );
      await Promise.race([validated.promise, save]);
      redis.client.set = async (...args) => {
        const result = await originalSet.apply(redis.client, args);
        if (args[0] === `refract:lock:calendar:${server.id}` && args[2]?.NX && result === null) blocked.resolve();
        return result;
      };
      deletion = ChannelService.delete(channel.id);
      // Before the fix deletion commits here. After it, a real failed lock acquisition proves
      // the delete reached the critical section and is waiting, without relying on host speed.
      await Promise.race([
        deletion,
        blocked.promise,
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Channel deletion did not reach the controlled boundary")),
            30_000,
          );
        }),
      ]);
      resume.resolve();
      const event = await save;
      assert.equal(await deletion, true);
      assert.equal(await database.Channel.findByPk(channel.id), null);
      const saved = await database.CalendarEvent.findByPk(event.id);
      assert.ok(saved, "Deleting the linked channel preserves its event");
      assert.equal(saved.channelId, null, "An in-flight calendar save must not restore a deleted channel link");
      // The creator attends with or without a channel; everyone chosen from the deleted one is gone.
      const attending = await database.CalendarReminder.findAll({ where: { eventId: event.id } });
      assert.deepEqual(
        attending.map((row) => row.userId),
        [owner.id],
        "Deleting the linked channel leaves only the event's creator attending",
      );
      assert.equal(await database.CalendarInvitation.count({ where: { eventId: event.id } }), 0);
      console.log(`PASS MariaDB calendar concurrency: channel deletion during event ${action}`);
    } finally {
      clearTimeout(timeout);
      resume.resolve();
      await Promise.allSettled([save, deletion]);
      CalendarService.validate = originalValidate;
      redis.client.set = originalSet;
    }
  }
} finally {
  try {
    if (redis) await redis.close();
  } finally {
    try {
      if (database) await database.sequelize.close();
    } finally {
      try {
        if (admin && ownsSchema) await admin.query(`DROP DATABASE \`${schema}\``);
      } finally {
        if (admin) await admin.end();
        // tsx's transform subprocess inherits this directory and keeps it open on Windows.
        require("esbuild").stop();
        process.chdir(originalDirectory);
        await rm(runPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  }
}
