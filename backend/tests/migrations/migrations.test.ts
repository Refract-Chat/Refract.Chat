import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "mocha";
import { QueryTypes, Sequelize } from "sequelize";

const directory = path.resolve(__dirname, "../../migrations");
const files = fs
  .readdirSync(directory)
  .filter((name) => name.endsWith(".js"))
  .sort();
const migrations = files.map((name) => require(path.join(directory, name)));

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

describe("migrations", () => {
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

  it("undo in reverse to an empty database", async () => {
    await withDatabase(async (db) => {
      await upAll(db);
      for (const migration of [...migrations].reverse()) await migration.down(db.getQueryInterface(), Sequelize);
      assert.deepEqual(await tables(db), []);
    });
  });
});
