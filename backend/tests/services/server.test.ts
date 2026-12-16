import { describe, it } from "mocha";
import assert from "node:assert/strict";

import ServerService from "../../src/services/server";
import ServerDeletionService from "../../src/services/serverDeletion";
import ServerMemberService from "../../src/services/serverMember";
import ChannelService from "../../src/services/channel";
import MessageService from "../../src/services/message";
import { createTestUser } from "../helpers";

describe("server service", () => {
  it("server service - happy path", async () => {
    // create admin user
    const user = await createTestUser("admin@test.com");

    // create new server
    const server = {
      name: "Test Server",
      description: "Server for testing",
      createdBy: user.id,
    };

    // create
    await ServerService.create(server);

    // list
    const serverList = await ServerService.list();
    assert.strictEqual(serverList.length, 1);
    assert.strictEqual(serverList[0].name, server.name);

    // getOne
    const serverGetOne = await ServerService.getOne(serverList[0].id);
    assert.strictEqual(serverGetOne.name, server.name);

    // update
    const updatedName = "Updated Test Server";
    await ServerService.update(serverList[0].id, { name: updatedName });

    const updatedServer = await ServerService.getOne(serverList[0].id);
    assert.strictEqual(updatedServer.name, updatedName);

    // delete clears roles, channels and memberships itself rather than relying on cascades
    const deleteResult = await ServerDeletionService.deleteServer(serverList[0].id);
    assert.strictEqual(deleteResult?.serverId, serverList[0].id);

    // check server gone
    const afterDeleteServerList = await ServerService.list();
    assert.strictEqual(afterDeleteServerList.length, 0);

    // check channels gone
    const channelList = await ChannelService.listAll();
    assert.strictEqual(channelList.length, 0);

    // check memberships gone
    const membershipList = await ServerMemberService.list(serverList[0].id);
    assert.strictEqual(membershipList.length, 0);
    // check messages gone
    const messageList = await MessageService.listAll();
    assert.strictEqual(messageList.length, 0);
  });

  it("create validates required fields and constraints", async () => {
    const user = await createTestUser(`server-create-validate-${Date.now()}@test.com`);

    await assert.rejects(
      () =>
        ServerService.create({
          name: "",
          createdBy: user.id,
        }),
      /Enter a server name/,
    );

    await assert.rejects(
      () =>
        ServerService.create({
          name: "valid",
          createdBy: 0 as any,
        }),
      /valid server creator is required/,
    );

    await assert.rejects(
      () =>
        ServerService.create({
          name: "x".repeat(129),
          createdBy: user.id,
        }),
      /Server names can contain at most 128 characters/,
    );

    await assert.rejects(
      () =>
        ServerService.create({
          name: "valid",
          description: "x".repeat(501),
          createdBy: user.id,
        }),
      /Server descriptions can contain at most 500 characters/,
    );

    await assert.rejects(
      () =>
        ServerService.create({
          name: "valid",
          color: "not-a-hex",
          createdBy: user.id,
        }),
      /Choose a valid hex colour/,
    );
  });

  it("update/getOne/delete return null or false for unknown server ids", async () => {
    const unknownId = 999999;

    const updated = await ServerService.update(unknownId, { name: "irrelevant" });
    assert.strictEqual(updated, null);

    const server = await ServerService.getOne(unknownId);
    assert.strictEqual(server, null);

    const deleted = await ServerDeletionService.deleteServer(unknownId);
    assert.strictEqual(deleted, null);
  });

  it("listByUser returns only servers where user is a member", async () => {
    const owner = await createTestUser(`server-list-owner-${Date.now()}@test.com`);
    const member = await createTestUser(`server-list-member-${Date.now()}@test.com`);
    const outsider = await createTestUser(`server-list-outsider-${Date.now()}@test.com`);

    const created = await ServerService.create({
      name: "Membership Server",
      createdBy: owner.id,
    });

    await ServerMemberService.addMember(created.server.id, member.id);

    const memberServers = await ServerService.listByUser(member.id);
    assert.strictEqual(memberServers.length, 1);
    assert.strictEqual(memberServers[0].id, created.server.id);

    const outsiderServers = await ServerService.listByUser(outsider.id);
    assert.deepStrictEqual(outsiderServers, []);
  });
});
