import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "mocha";
import { QueryTypes, Sequelize } from "sequelize";

const LAST = "20261214000000-refresh-token-rotation.js";
const directory = path.resolve(__dirname, "../../migrations");
const files = fs
  .readdirSync(directory)
  .filter((name) => name.endsWith(".js"))
  .sort();
const migrations = files.map((name) => require(path.join(directory, name)));
const guard = require(path.join(directory, "20261216000000-baseline.js"));

async function withDatabase(check: (db: Sequelize) => Promise<void>) {
  const db = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
  try {
    await check(db);
  } finally {
    await db.close();
  }
}

const upAll = async (db: Sequelize) => {
  for (const migration of migrations) await migration.up(db.getQueryInterface(), Sequelize);
};

const tables = async (db: Sequelize) =>
  ((await db.getQueryInterface().showAllTables()) as unknown as string[])
    .filter((name) => name !== "sqlite_sequence")
    .sort();

const ledger = async (db: Sequelize, names: string[]) => {
  await db.query("CREATE TABLE SequelizeMeta (name VARCHAR(255) NOT NULL PRIMARY KEY)");
  for (const name of names) await db.query("INSERT INTO SequelizeMeta (name) VALUES (?)", { replacements: [name] });
};

describe("baseline migrations", () => {
  it("create one table each on an empty database", async () => {
    await withDatabase(async (db) => {
      await upAll(db);
      assert.equal((await tables(db)).length, files.filter((name) => name.includes("-create-")).length);

      const now = new Date();
      const user = (id: number, username: string) => ({
        id,
        guid: `user:a.example:${id}`,
        username,
        createdAt: now,
        updatedAt: now,
      });
      await db.getQueryInterface().bulkInsert("Users", [user(1, "alice")]);
      await assert.rejects(db.getQueryInterface().bulkInsert("Users", [user(2, "Alice")]), {
        name: "SequelizeUniqueConstraintError",
      });
    });
  });

  it("leave a database the migrations before them made as it is", async () => {
    await withDatabase(async (db) => {
      await upAll(db);
      await ledger(db, [LAST]);
      const now = new Date();
      await db
        .getQueryInterface()
        .bulkInsert("Users", [{ id: 1, guid: "user:a.example:1", username: "alice", createdAt: now, updatedAt: now }]);
      const before = await tables(db);
      await upAll(db);
      assert.deepEqual(await tables(db), before);
      assert.deepEqual(await db.query("SELECT id FROM Users", { type: QueryTypes.SELECT }), [{ id: 1 }]);
    });
  });

  it("refuse an older database rather than building over it", async () => {
    for (const names of [["20261213000000-user-message-policy.js"], null]) {
      await withDatabase(async (db) => {
        await db.query("CREATE TABLE Users (id INTEGER PRIMARY KEY)");
        if (names) await ledger(db, names);
        await assert.rejects(guard.up(db.getQueryInterface(), Sequelize), /older than the migration baseline/);
      });
    }
  });

  it("undo in reverse to an empty database", async () => {
    await withDatabase(async (db) => {
      await upAll(db);
      for (const migration of [...migrations].reverse()) await migration.down(db.getQueryInterface(), Sequelize);
      assert.deepEqual(await tables(db), []);
    });
  });
});
