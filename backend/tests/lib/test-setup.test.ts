import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { DataTypes, Sequelize } from "sequelize";
import { initializeTestDatabase, resetTestDatabase, setupStep } from "../setup";

describe("isolated test database setup", () => {
  it("clears cyclic foreign keys and resets identities without rebuilding the schema", async () => {
    const connection = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
    const Parent = connection.define("Parent", {
      name: { type: DataTypes.STRING, unique: true },
      childId: { type: DataTypes.INTEGER, references: { model: "Children", key: "id" } },
    });
    const Child = connection.define("Child", {
      parentId: { type: DataTypes.INTEGER, references: { model: "Parents", key: "id" } },
    });
    try {
      await initializeTestDatabase(connection);
      const [schema] = await connection.query("PRAGMA schema_version");
      for (let iteration = 0; iteration < 2; iteration++) {
        const parent = await Parent.create({ name: "same name every test" });
        const child = await Child.create({ parentId: parent.get("id") });
        await parent.update({ childId: child.get("id") });
        assert.equal(parent.get("id"), 1);
        assert.equal(child.get("id"), 1);
        await resetTestDatabase(connection);
        assert.equal(await Parent.count(), 0);
        assert.equal(await Child.count(), 0);
        assert.deepEqual((await connection.query("PRAGMA schema_version"))[0], schema);
      }
      await assert.rejects(() => Child.create({ parentId: 42 }), { name: "SequelizeForeignKeyConstraintError" });
    } finally {
      await connection.close();
    }
  });

  it("refuses a file-backed database before any connection or deletion", async () => {
    const connection = new Sequelize({ dialect: "sqlite", storage: "do-not-create.sqlite", logging: false });
    try {
      await assert.rejects(() => resetTestDatabase(connection), /isolated, in-memory SQLite/);
    } finally {
      await connection.close();
    }
  });

  it("identifies the failed setup stage and preserves the original error", async () => {
    const cause = new Error("test connection failure");
    await assert.rejects(
      () =>
        setupStep("Redis connection", async () => {
          throw cause;
        }),
      (error: Error) => error.message.includes("Redis connection") && error.cause === cause,
    );
  });
});
