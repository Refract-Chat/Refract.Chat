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

const run = (db: Sequelize, name: string) => require(path.join(directory, name)).up(db.getQueryInterface(), Sequelize);
const now = new Date();
const user = (id: number, preferences: unknown = null) => ({
  id,
  guid: `user:a.example:${id}`,
  username: `user${id}`,
  preferences: preferences === null ? null : JSON.stringify(preferences),
  createdAt: now,
  updatedAt: now,
});

const tables = async (db: Sequelize) =>
  ((await db.getQueryInterface().showAllTables()) as unknown as string[])
    .filter((name) => name !== "sqlite_sequence")
    .sort();

describe("migrations", () => {
  it("create one table each on an empty database", async () => {
    await withDatabase(async (db) => {
      await upAll(db);
      const dropped = files.filter((name) => name.includes("-drop-")).length;
      assert.equal((await tables(db)).length, files.filter((name) => name.includes("-create-")).length - dropped);

      await db.getQueryInterface().bulkInsert("Users", [{ ...user(1), username: "alice" }]);
      await assert.rejects(db.getQueryInterface().bulkInsert("Users", [{ ...user(2), username: "Alice" }]), {
        name: "SequelizeUniqueConstraintError",
      });
    });
  });

  it("record an older message's audience as named directly", async () => {
    await withDatabase(async (db) => {
      await upAll(db);
      const message = (id: number, audience: string | null, direct: string | null) => ({
        id,
        guid: `message:a.example:${id}`,
        mentionUserIds: audience,
        mentionDirectUserIds: direct,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .getQueryInterface()
        .bulkInsert("Messages", [
          message(1, "[1,2]", null),
          message(2, "[3]", "null"),
          message(3, "[1,2]", "[2]"),
          message(4, null, null),
        ]);
      await run(db, "20261217000000-record-old-mention-reasons.js");
      const rows = await db.query("SELECT id, mentionUserIds, mentionDirectUserIds FROM Messages ORDER BY id", {
        type: QueryTypes.SELECT,
      });
      assert.deepEqual(
        rows.map((row: any) => [row.id, row.mentionDirectUserIds]),
        [
          [1, "[1,2]"],
          [2, "[3]"],
          [3, "[2]"],
          [4, null],
        ],
      );
    });
  });

  it("remove sessions that belong to no sign-in", async () => {
    await withDatabase(async (db) => {
      await upAll(db);
      await db.getQueryInterface().bulkInsert("Users", [user(1)]);
      const token = (id: number, tokenType: string, parentGuid: string | null) => ({
        id,
        userId: 1,
        guid: `token:a.example:${id}`,
        tokenHash: `hash-${id}`,
        tokenType,
        parentGuid,
        expiresAt: now,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .getQueryInterface()
        .bulkInsert("UserTokens", [
          token(1, "REFRESH", null),
          token(2, "SESSION", "token:a.example:1"),
          token(3, "SESSION", null),
          token(4, "BOT", null),
        ]);
      await run(db, "20261217000001-remove-sessions-without-sign-in.js");
      const rows = await db.query("SELECT id FROM UserTokens ORDER BY id", { type: QueryTypes.SELECT });
      assert.deepEqual(
        rows.map((row: any) => row.id),
        [1, 2, 4],
      );
    });
  });

  it("rewrite preferences saved in forms the apps no longer read", async () => {
    await withDatabase(async (db) => {
      await upAll(db);
      const current = {
        beamEnabled: true,
        livekitAudioConfig: { voiceFilter: "custom", voiceFilterOptions: { pitch: 1 } },
      };
      await db
        .getQueryInterface()
        .bulkInsert("Users", [
          user(1, { livekitAudioConfig: { voiceFilter: "oldMan", voiceFilterOptions: { pitch: 9 }, inputVolume: 80 } }),
          user(2, { flickEnabled: false, pushDuringDnd: true, colorTheme: "pure-gold" }),
          user(3, { flickEnabled: false, beamEnabled: true }),
          user(4, current),
          user(5),
        ]);
      await db.query("UPDATE Users SET preferences = 'not json \"voiceFilter\"' WHERE id = 5");
      await run(db, "20261217000002-rewrite-old-preferences.js");
      const rows = await db.query("SELECT id, preferences FROM Users ORDER BY id", { type: QueryTypes.SELECT });
      const saved = Object.fromEntries(rows.map((row: any) => [row.id, row.preferences]));
      assert.deepEqual(JSON.parse(saved[1]), {
        livekitAudioConfig: {
          voiceFilter: "custom",
          voiceFilterOptions: { warmth: -5, breathiness: 67, quaver: 70 },
          inputVolume: 80,
        },
      });
      assert.deepEqual(JSON.parse(saved[2]), { beamEnabled: false, colorTheme: "pure-gold" });
      assert.deepEqual(JSON.parse(saved[3]), { beamEnabled: true });
      assert.equal(saved[4], JSON.stringify(current));
      assert.equal(saved[5], 'not json "voiceFilter"');
    });
  });

  it("drop server invites, keeping the text of the messages that carried them", async () => {
    await withDatabase(async (db) => {
      await upAll(db);
      const name = "20261229000000-drop-server-invites.js";
      await require(path.join(directory, name)).down(db.getQueryInterface(), Sequelize);
      await db.getQueryInterface().bulkInsert("Messages", [
        {
          id: 1,
          guid: "message:a.example:1",
          content: "Invited you to join Home",
          inviteServerId: 3,
          inviteStatus: "pending",
          createdAt: now,
          updatedAt: now,
        },
      ]);
      await run(db, name);
      const [row] = await db.query<any>("SELECT * FROM Messages", { type: QueryTypes.SELECT });
      assert.equal(row.content, "Invited you to join Home");
      assert.deepEqual(
        Object.keys(row).filter((column) => column.startsWith("invite")),
        [],
      );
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
