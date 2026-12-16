import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { Sequelize, QueryTypes } from "sequelize";
import { serializePermissions } from "@refract-chat/sdk";
import { STANDARD_ROLES } from "../../src/lib/standardRoles";

const seed = require("../../seeders/20260315000000-init-demo-server");

describe("demo seed against the migrated database", function () {
  this.timeout(30000);
  let database: Sequelize;
  const rows = (sql: string) => database.query<any>(sql, { type: QueryTypes.SELECT });
  const count = async (table: string) => Number((await rows(`SELECT COUNT(*) AS count FROM ${table}`))[0].count);
  const up = () => seed.up(database.getQueryInterface(), Sequelize);
  const down = () => seed.down(database.getQueryInterface(), Sequelize);
  const dates = () => ({ createdAt: new Date(), updatedAt: new Date() });

  beforeEach(async () => {
    database = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false });
    const migrations = path.resolve(__dirname, "../../migrations");
    // sync() would miss migration defaults, constraints, and schema drift.
    for (const file of fs
      .readdirSync(migrations)
      .filter((name) => name.endsWith(".js"))
      .sort()) {
      await require(path.join(migrations, file)).up(database.getQueryInterface(), Sequelize);
    }
  });

  afterEach(async () => {
    await database.close();
  });

  it("creates usable accounts, current roles, private categories, and linked message examples", async () => {
    await up();
    assert.equal(await count("Users"), 6);
    assert.equal(await count("Servers"), 2);
    assert.equal(await count("Channels"), 20);
    assert.equal(await count("Messages"), 51625);
    const authMethods = await rows("SELECT * FROM UserAuthMethods ORDER BY userId");
    assert.equal(authMethods.length, 6);
    for (const auth of authMethods) {
      assert(await bcrypt.compare("password", auth.methodSecret), `Demo account ${auth.methodIdent} can log in`);
      assert.equal(auth.emailVerified, auth.methodIdent === "charlie@localhost" ? null : 1);
    }

    for (const server of await rows("SELECT * FROM Servers")) {
      const roles = await rows(`SELECT * FROM ServerRoles WHERE serverId = ${server.id} ORDER BY position`);
      assert.deepEqual(
        roles.map((role) => role.systemKey),
        ["owner", "admin", "moderator", "member", "guest"],
      );
      for (const [position, role] of roles.entries()) {
        assert.equal(role.position, position);
        assert.equal(role.serverPermissionMask, serializePermissions(STANDARD_ROLES[position].serverPermissionMask));
        assert.equal(
          role.defaultChannelPermissionMask,
          serializePermissions(STANDARD_ROLES[position].defaultChannelPermissionMask),
        );
      }
      assert.equal(server.defaultRoleId, roles.find((role) => role.systemKey === "member").id);
      const [owner] = await rows(
        `SELECT * FROM ServerMemberRoles WHERE serverId = ${server.id} AND roleId = ${roles[0].id}`,
      );
      assert.equal(owner.userId, server.createdBy);
      const [landingChannel] = await rows(
        `SELECT * FROM Channels WHERE id = ${JSON.parse(server.config).defaultChannelId}`,
      );
      assert.equal(landingChannel.serverId, server.id);
      assert.equal(landingChannel.isPrivate, 0);
    }

    const [category] = await rows("SELECT * FROM ChannelCategories WHERE id = 1");
    assert.equal(category.isPrivate, 1);
    const categoryRoles = await rows(
      "SELECT roleId, allowPermissionMask, denyPermissionMask FROM CategoryServerRoles WHERE categoryId = 1 ORDER BY roleId",
    );
    assert.equal(categoryRoles.length, 3);
    for (const channel of await rows("SELECT * FROM Channels WHERE categoryId = 1")) {
      assert.equal(channel.isPrivate, 1);
      assert.equal(channel.syncedWithCategory, 1);
      assert.deepEqual(
        await rows(
          `SELECT roleId, allowPermissionMask, denyPermissionMask FROM ChannelServerRoles WHERE channelId = ${channel.id} ORDER BY roleId`,
        ),
        categoryRoles,
      );
    }
    assert.equal((await rows("SELECT slowModeSeconds FROM Channels WHERE id = 4"))[0].slowModeSeconds, 5);
    assert.equal((await rows("SELECT userLimit FROM Channels WHERE id = 6"))[0].userLimit, 10);

    const [reply] = await rows("SELECT * FROM Messages WHERE replyToMessageId IS NOT NULL");
    const [welcome] = await rows(`SELECT * FROM Messages WHERE id = ${reply.replyToMessageId}`);
    assert.equal(reply.channelId, welcome.channelId);
    assert.equal(reply.isUrgent, 1);
    assert.deepEqual(JSON.parse(reply.mentionUserIds), [3]);
    assert.deepEqual(JSON.parse(reply.mentionDirectUserIds), [3]);
    const [forward] = await rows("SELECT * FROM Messages WHERE forwardedFromMessageId IS NOT NULL");
    assert.equal(forward.forwardedFromMessageId, welcome.id);
    assert.equal(forward.forwardedFromChannelId, welcome.channelId);
    assert.equal(await count("MessageReactions"), 3);
    assert.equal((await rows("SELECT * FROM ChannelPins"))[0].messageId, welcome.id);
    assert.equal(await count("ChannelReads"), 1);
    assert.equal(await count("UserNotificationSettings"), 1);
    assert.equal(await count("UserPeerSettings"), 1);

    assert.deepEqual(
      await rows(`SELECT m.id FROM Messages m JOIN Channels c ON c.id = m.channelId
      WHERE c.type = 'PRIVATE' AND NOT EXISTS
      (SELECT 1 FROM ChannelMembers cm WHERE cm.channelId = m.channelId AND cm.userId = m.createdBy)`),
      [],
    );
    assert.deepEqual(await rows("SELECT id FROM Messages WHERE createdBy IN (4, 6)"), []);
    assert.deepEqual(await rows("PRAGMA foreign_key_check"), []);
  });

  it("can run twice without changing existing rows or password hashes", async () => {
    await up();
    const before = await rows("SELECT * FROM UserAuthMethods ORDER BY id");
    await up();
    assert.equal(await count("Messages"), 51625);
    assert.equal(await count("ServerRoles"), 10);
    assert.deepEqual(await rows("SELECT * FROM UserAuthMethods ORDER BY id"), before);
  });

  it("rolls every insert back after a late failure and can be retried", async () => {
    const queryInterface = database.getQueryInterface();
    const original = queryInterface.bulkInsert;
    queryInterface.bulkInsert = async function (table, ...args) {
      if (table === "Friendships") throw new Error("Injected seed failure");
      return original.call(this, table, ...args);
    };
    try {
      await assert.rejects(up(), /Injected seed failure/);
    } finally {
      queryInterface.bulkInsert = original;
    }
    for (const table of await queryInterface.showAllTables())
      assert.equal(await count(String(table)), 0, String(table));
    await up();
    assert.equal(await count("Users"), 6);
    assert.equal(await count("Messages"), 51625);
  });

  it("skips a populated database and undo leaves unrelated records intact", async () => {
    await database
      .getQueryInterface()
      .bulkInsert("Users", [{ id: 1, guid: "user:existing", username: "existing", ...dates() }]);
    await up();
    assert.equal(await count("Users"), 1);
    assert.equal(await count("UserAuthMethods"), 0);
    assert.equal(await count("Servers"), 0);
    await down();
    assert.equal((await rows("SELECT * FROM Users"))[0].guid, "user:existing");
  });

  it("undoes its fixtures, supports reseeding with advanced sequences, and preserves unrelated data", async () => {
    await up();
    const [first] = await rows("SELECT id FROM Messages WHERE replyToMessageId IS NOT NULL");
    await down();
    for (const table of await database.getQueryInterface().showAllTables())
      assert.equal(await count(String(table)), 0, String(table));
    await up();
    const [second] = await rows("SELECT id, replyToMessageId FROM Messages WHERE replyToMessageId IS NOT NULL");
    assert(second.id > first.id);
    assert.equal((await rows(`SELECT channelId FROM Messages WHERE id = ${second.replyToMessageId}`))[0].channelId, 4);

    const queryInterface = database.getQueryInterface();
    await queryInterface.bulkInsert("Users", [{ id: 100, guid: "user:unrelated", username: "unrelated", ...dates() }]);
    await queryInterface.bulkInsert("Servers", [
      { id: 100, guid: "server:unrelated", name: "Unrelated", createdBy: 100, ...dates() },
    ]);
    await queryInterface.bulkInsert("Channels", [
      { id: 100, guid: "channel:unrelated", serverId: 100, name: "Unrelated", type: "SERVER_TEXT", ...dates() },
    ]);
    await queryInterface.bulkInsert("Messages", [
      { guid: "message:unrelated", channelId: 100, createdBy: 100, content: "Keep me", ...dates() },
    ]);
    await down();
    await down();
    for (const table of ["Users", "Servers", "Channels", "Messages"]) assert.equal(await count(table), 1, table);
    assert.equal((await rows("SELECT * FROM Messages"))[0].content, "Keep me");
    assert.deepEqual(await rows("PRAGMA foreign_key_check"), []);
  });
});
