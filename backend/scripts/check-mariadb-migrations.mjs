import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const backendPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(backendPath, "package.json"));
const { Sequelize, QueryTypes } = require("sequelize");
const mariadb = require("mariadb");
const host = process.env.MIGRATION_TEST_HOST;
const port = Number(process.env.MIGRATION_TEST_PORT || 3306);
const ciService = host === "mariadb-migrations" && port === 3306;
const localService = ["127.0.0.1", "localhost"].includes(host) && port > 1024 && port !== 3306;
assert.ok(
  Number.isInteger(port) && port <= 65535 && (ciService || localService),
  "MIGRATION_TEST_HOST must be mariadb-migrations:3306 or a dedicated loopback port other than 3306",
);

// These fixed credentials belong only to the disposable MariaDB test service.
// Never read DATABASE_URL or a developer's .env, and never accept a database to reset.
const password = "migration-test-only";
// the last of the migrations the baseline replaces: a database that ran it already has the schema
const replaced = "20261214000000-refresh-token-rotation.js";
const migrationsPath = path.join(backendPath, "migrations");
const expectedMigrations = (await readdir(migrationsPath)).filter((name) => name.endsWith(".js")).sort();
const runPath = await mkdtemp(path.join(tmpdir(), "refract-migrations-"));
const ownedSchemas = [];
let admin;

function sequelizeCli(databaseUrl, command = "db:migrate", ...args) {
  return spawnSync(
    process.execPath,
    [
      require.resolve("sequelize-cli/lib/sequelize"),
      command,
      "--env",
      "production",
      "--config",
      path.join(backendPath, "config/config.json"),
      "--migrations-path",
      migrationsPath,
      ...args,
    ],
    {
      cwd: runPath,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        BASE_DOMAIN: "migration.example.test",
        DATABASE_URL: databaseUrl,
      },
      encoding: "utf8",
      timeout: 180_000,
    },
  );
}

function migrate(databaseUrl, command = "db:migrate", ...args) {
  const result = sequelizeCli(databaseUrl, command, ...args);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(" ")} failed${result.error ? `: ${result.error.message}` : ""}`,
  );
}

async function scenario(name, check) {
  const schema = `refract_migration_test_${randomUUID().replaceAll("-", "")}`;
  assert.match(schema, /^refract_migration_test_[a-f0-9]{32}$/);
  // CREATE (without IF NOT EXISTS) establishes ownership before any cleanup is allowed.
  await admin.query(`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  ownedSchemas.push(schema);
  const url = `mariadb://root:${password}@${host}:${port}/${schema}`;
  const db = new Sequelize(url, { dialect: "mariadb", logging: false });
  try {
    await check(db, url);
    console.log(`PASS MariaDB migrations: ${name}`);
  } finally {
    await db.close();
  }
}

const ledger = async (db) =>
  (await db.query("SELECT name FROM SequelizeMeta ORDER BY name", { type: QueryTypes.SELECT })).map((row) => row.name);

const tables = async (db) =>
  (await db.getQueryInterface().showAllTables()).map((table) => (typeof table === "string" ? table : table.tableName));

// the baseline: its guard and one migration per table, all dated the day the earlier migrations were replaced
const baseline = expectedMigrations.filter((name) => name.startsWith("20261216000"));

try {
  const deadline = Date.now() + 30_000;
  while (!admin) {
    try {
      admin = await mariadb.createConnection({ host, port, user: "root", password, connectTimeout: 5000 });
    } catch (error) {
      if (Date.now() >= deadline)
        throw new Error("Dedicated migration-test MariaDB did not become ready", { cause: error });
      await delay(250);
    }
  }
  const [version] = await admin.query("SELECT VERSION() AS version");
  assert.match(version.version, /^10\.6\.11(?:-|$)/, "Use the production MariaDB 10.6.11 image for this check");
  console.log(
    `Migration gate: Node ${process.version}, MariaDB ${version.version}, ${expectedMigrations.length} migrations`,
  );

  await scenario("fresh database", async (db, url) => {
    migrate(url);
    assert.deepEqual(await ledger(db), expectedMigrations);
    migrate(url);
    assert.deepEqual(await ledger(db), expectedMigrations);
  });

  await scenario("a database that ran the migrations the baseline replaces", async (db, url) => {
    // the same schema, with the ledger those migrations left
    migrate(url, "db:migrate", "--to", baseline.at(-1));
    await db.query("DELETE FROM SequelizeMeta");
    await db.query("INSERT INTO SequelizeMeta (name) VALUES (?)", { replacements: [replaced] });
    const now = new Date();
    await db
      .getQueryInterface()
      .bulkInsert("Users", [
        { id: 1, guid: "user:migration.example.test:a", username: "a", createdAt: now, updatedAt: now },
      ]);
    const before = (await tables(db)).sort();
    migrate(url, "db:migrate", "--to", baseline.at(-1));
    assert.deepEqual(await ledger(db), [replaced, ...baseline].sort());
    assert.deepEqual((await tables(db)).sort(), before);
    assert.equal((await db.query("SELECT id FROM Users", { type: QueryTypes.SELECT })).length, 1);
  });

  await scenario("an older database is refused", async (db, url) => {
    await db.query("CREATE TABLE Users (id INTEGER PRIMARY KEY)");
    await db.query("CREATE TABLE SequelizeMeta (name VARCHAR(255) NOT NULL PRIMARY KEY)");
    await db.query("INSERT INTO SequelizeMeta (name) VALUES ('20261213000000-user-message-policy.js')");
    const result = sequelizeCli(url);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /older than the migration baseline/);
    assert.deepEqual((await tables(db)).sort(), ["SequelizeMeta", "Users"]);
  });

  await scenario("undo every migration, then migrate again", async (db, url) => {
    migrate(url);
    migrate(url, "db:migrate:undo:all");
    assert.deepEqual(await tables(db), ["SequelizeMeta"]);
    migrate(url);
    assert.deepEqual(await ledger(db), expectedMigrations);
  });

  await scenario("calendar foreign keys", async (db, url) => {
    migrate(url);
    const qi = db.getQueryInterface();
    const dates = { createdAt: new Date("2026-11-05T12:00:00.123Z"), updatedAt: new Date("2026-11-05T12:00:00.456Z") };
    await qi.bulkInsert("Users", [
      { id: 1, guid: "user:migration.example.test:owner", username: "owner", instanceRole: "ADMIN", ...dates },
      { id: 2, guid: "user:migration.example.test:member", username: "member", instanceRole: "USER", ...dates },
    ]);
    await qi.bulkInsert("Servers", [
      { id: 1, guid: "server:migration.example.test:server", name: "Calendar fixture", createdBy: 1, ...dates },
    ]);

    const calendarTables = ["CalendarEvents", "CalendarReminders", "CalendarReads", "CalendarInvitations"];
    const event = {
      id: 1,
      serverId: 1,
      createdBy: 1,
      name: "Calendar fixture",
      startsAt: new Date("2026-11-06T12:00:00.123Z"),
      endsAt: new Date("2026-11-06T13:00:00.456Z"),
      ...dates,
    };
    const children = {
      CalendarReminders: { eventId: 1, userId: 2, snoozedUntil: dates.updatedAt, ...dates },
      CalendarReads: { eventId: 1, serverId: 1, userId: 2, ...dates },
      CalendarInvitations: { eventId: 1, serverId: 1, userId: 2, invitedBy: 1, ...dates },
    };
    const rows = (table) =>
      db.query(`SELECT * FROM ${qi.quoteIdentifier(table)} ORDER BY id`, { type: QueryTypes.SELECT });
    const seedChildren = async () => {
      for (const [table, row] of Object.entries(children)) await qi.bulkInsert(table, [row]);
    };
    await qi.bulkInsert("CalendarEvents", [event]);
    await seedChildren();
    const [saved] = await rows("CalendarEvents");
    assert.equal(saved.startsAt.toISOString(), event.startsAt.toISOString());
    assert.equal(saved.endsAt.toISOString(), event.endsAt.toISOString());
    const [invitation] = await rows("CalendarInvitations");
    assert.equal(invitation.status, "pending");
    assert.equal(invitation.readAt, null);

    for (const [table, row] of Object.entries(children)) {
      await assert.rejects(qi.bulkInsert(table, [row]), { name: "SequelizeUniqueConstraintError" });
      await assert.rejects(qi.bulkInsert(table, [{ ...row, eventId: 999 }]), {
        name: "SequelizeForeignKeyConstraintError",
      });
    }

    await qi.bulkInsert("Medias", [
      { id: 1, guid: "media:migration.example.test:banner", storageKey: "banner", ...dates },
    ]);
    await qi.bulkUpdate("CalendarEvents", { banner: 1 }, { id: 1 });
    await qi.bulkDelete("Medias", { id: 1 });
    assert.equal((await rows("CalendarEvents"))[0].banner, null);
    assert.equal((await rows("CalendarInvitations")).length, 1);

    await qi.bulkDelete("Users", { id: 2 });
    for (const table of Object.keys(children)) assert.deepEqual(await rows(table), []);
    assert.equal((await rows("CalendarEvents")).length, 1);
    for (const row of Object.values(children)) row.userId = 1;
    await seedChildren();
    await qi.bulkDelete("CalendarEvents", { id: 1 });
    for (const table of calendarTables) assert.deepEqual(await rows(table), []);
    await qi.bulkInsert("CalendarEvents", [event]);
    await seedChildren();
    await qi.bulkDelete("Servers", { id: 1 });
    for (const table of calendarTables) assert.deepEqual(await rows(table), []);
  });
} finally {
  try {
    if (admin) {
      for (const schema of ownedSchemas) await admin.query(`DROP DATABASE \`${schema}\``);
    }
  } finally {
    if (admin) await admin.end();
    await rm(runPath, { recursive: true, force: true });
  }
}
