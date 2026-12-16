import { describe, it } from "mocha";
import assert from "node:assert/strict";

import ServerService from "../../src/services/server";
import ChannelService from "../../src/services/channel";
import CategoryService from "../../src/services/category";
import { createTestUser } from "../helpers";

describe("channel/category ordering services", () => {
  it("channel create appends position within the same category and listByServer stays sorted", async () => {
    const user = await createTestUser("channel-order@test.com");
    const createdServer = await ServerService.create({
      name: "Ordering Server",
      createdBy: user.id,
    });

    const categoryId = createdServer.category.id;

    const firstChannel = await ChannelService.create({
      serverId: createdServer.server.id,
      categoryId,
      name: "first-extra",
      type: "SERVER_TEXT",
      createdBy: user.id,
    });
    const secondChannel = await ChannelService.create({
      serverId: createdServer.server.id,
      categoryId,
      name: "second-extra",
      type: "SERVER_TEXT",
      createdBy: user.id,
    });

    assert.ok(secondChannel.position > firstChannel.position);

    const channels = await ChannelService.listByServer(createdServer.server.id);
    const positions = channels.map((channel) => channel.position);
    const sortedPositions = [...positions].sort((a, b) => a - b);

    assert.deepStrictEqual(positions, sortedPositions);
    assert.ok(
      channels.findIndex((channel) => channel.id === firstChannel.id) <
        channels.findIndex((channel) => channel.id === secondChannel.id),
    );
  });

  it("category create appends position and getByServerId returns sorted categories", async () => {
    const user = await createTestUser("category-order@test.com");
    const createdServer = await ServerService.create({
      name: "Category Ordering Server",
      createdBy: user.id,
    });

    const firstCategory = await CategoryService.create({
      serverId: createdServer.server.id,
      name: "Projects",
    });
    const secondCategory = await CategoryService.create({
      serverId: createdServer.server.id,
      name: "Archive",
    });

    assert.ok(secondCategory.position > firstCategory.position);

    const categories = await CategoryService.getByServerId(createdServer.server.id);
    const positions = categories.map((category) => category.position);
    const sortedPositions = [...positions].sort((a, b) => a - b);

    assert.deepStrictEqual(positions, sortedPositions);
    assert.ok(
      categories.findIndex((category) => category.id === firstCategory.id) <
        categories.findIndex((category) => category.id === secondCategory.id),
    );
  });

  it("channel create appends position for uncategorized channels", async () => {
    const user = await createTestUser(`channel-order-uncat-${Date.now()}@test.com`);
    const createdServer = await ServerService.create({
      name: `Ordering Server No Category ${Date.now()}`,
      createdBy: user.id,
    });

    const firstChannel = await ChannelService.create({
      serverId: createdServer.server.id,
      name: "uncategorized-one",
      type: "SERVER_TEXT",
      createdBy: user.id,
    });
    const secondChannel = await ChannelService.create({
      serverId: createdServer.server.id,
      name: "uncategorized-two",
      type: "SERVER_TEXT",
      createdBy: user.id,
    });

    assert.ok(secondChannel.position > firstChannel.position);
  });

  it("category create respects explicit position and returns trimmed names", async () => {
    const user = await createTestUser(`category-explicit-position-${Date.now()}@test.com`);
    const createdServer = await ServerService.create({
      name: `Category Ordering Explicit ${Date.now()}`,
      createdBy: user.id,
    });

    const highPositionCategory = await CategoryService.create({
      serverId: createdServer.server.id,
      name: "  High Position  ",
      position: 100,
    });
    const lowPositionCategory = await CategoryService.create({
      serverId: createdServer.server.id,
      name: " Low Position ",
      position: 5,
    });

    assert.strictEqual(highPositionCategory.name, "High Position");
    assert.strictEqual(lowPositionCategory.name, "Low Position");

    const categories = await CategoryService.getByServerId(createdServer.server.id);
    assert.ok(
      categories.findIndex((category) => category.id === lowPositionCategory.id) <
        categories.findIndex((category) => category.id === highPositionCategory.id),
    );
  });
});
