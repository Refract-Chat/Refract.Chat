import { describe, it } from "mocha";
import assert from "node:assert/strict";

import { createTestUser } from "../helpers";
import UserService from "../../src/services/user";
import database from "../../models";

const makeGuid = (prefix: string) => `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;

const createAcceptedFriendship = async (userId1: number, userId2: number) => {
  await database.Friendship.create({
    initiatorId: userId1,
    recipientId: userId2,
    status: "ACCEPTED",
  });
};

const createSharedServerMembership = async (viewerUserId: number, targetUserId: number) => {
  const server = await database.Server.create({
    guid: makeGuid("server"),
    createdBy: viewerUserId,
    name: "visibility test server",
  });

  await database.ServerMember.create({ serverId: server.id, userId: viewerUserId });
  await database.ServerMember.create({ serverId: server.id, userId: targetUserId });

  return server;
};

const createSharedDmChannel = async (viewerUserId: number, targetUserId: number) => {
  const channel = await database.Channel.create({
    guid: makeGuid("channel"),
    type: "PRIVATE",
    serverId: null,
    categoryId: null,
    name: null,
    createdBy: viewerUserId,
  });

  await database.ChannelMember.create({ channelId: channel.id, userId: viewerUserId, role: "ADMIN" });
  await database.ChannelMember.create({ channelId: channel.id, userId: targetUserId, role: "MEMBER" });

  return channel;
};

describe("user visibility service", () => {
  it("canViewFullUserProfile: returns true for self", async () => {
    const user = await createTestUser(`visibility-profile-self-${Date.now()}@test.com`);

    const canView = await UserService.canViewFullUserProfile(user.id, user.id);

    assert.strictEqual(canView, true);
  });

  it("canViewFullUserProfile: returns false for unrelated users", async () => {
    const viewer = await createTestUser(`visibility-profile-unrelated-viewer-${Date.now()}@test.com`);
    const target = await createTestUser(`visibility-profile-unrelated-target-${Date.now()}@test.com`);

    const canView = await UserService.canViewFullUserProfile(viewer.id, target.id);

    assert.strictEqual(canView, false);
  });

  it("canViewFullUserProfile: returns true for friends", async () => {
    const viewer = await createTestUser(`visibility-profile-friend-viewer-${Date.now()}@test.com`);
    const target = await createTestUser(`visibility-profile-friend-target-${Date.now()}@test.com`);

    await createAcceptedFriendship(viewer.id, target.id);

    const canView = await UserService.canViewFullUserProfile(viewer.id, target.id);

    assert.strictEqual(canView, true);
  });

  it("canViewFullUserProfile: returns false for pending friendship", async () => {
    const viewer = await createTestUser(`visibility-profile-pending-viewer-${Date.now()}@test.com`);
    const target = await createTestUser(`visibility-profile-pending-target-${Date.now()}@test.com`);

    await database.Friendship.create({
      initiatorId: viewer.id,
      recipientId: target.id,
      status: "PENDING",
    });

    const canView = await UserService.canViewFullUserProfile(viewer.id, target.id);

    assert.strictEqual(canView, false);
  });

  it("canViewUserStatus: returns false for unrelated users", async () => {
    const viewer = await createTestUser(`visibility-status-unrelated-viewer-${Date.now()}@test.com`);
    const target = await createTestUser(`visibility-status-unrelated-target-${Date.now()}@test.com`);

    const canView = await UserService.canViewUserStatus(viewer.id, target.id);

    assert.strictEqual(canView, false);
  });

  it("canViewUserStatus: returns true for self", async () => {
    const user = await createTestUser(`visibility-status-self-${Date.now()}@test.com`);

    const canView = await UserService.canViewUserStatus(user.id, user.id);

    assert.strictEqual(canView, true);
  });

  it("canViewUserStatus: returns true for friends", async () => {
    const viewer = await createTestUser(`visibility-status-friend-viewer-${Date.now()}@test.com`);
    const target = await createTestUser(`visibility-status-friend-target-${Date.now()}@test.com`);

    await createAcceptedFriendship(viewer.id, target.id);

    const canView = await UserService.canViewUserStatus(viewer.id, target.id);

    assert.strictEqual(canView, true);
  });

  it("canViewUserStatus: returns false for pending friendship", async () => {
    const viewer = await createTestUser(`visibility-status-pending-viewer-${Date.now()}@test.com`);
    const target = await createTestUser(`visibility-status-pending-target-${Date.now()}@test.com`);

    await database.Friendship.create({
      initiatorId: viewer.id,
      recipientId: target.id,
      status: "PENDING",
    });

    const canView = await UserService.canViewUserStatus(viewer.id, target.id);

    assert.strictEqual(canView, false);
  });

  it("canViewUserStatus: returns true for shared server membership", async () => {
    const viewer = await createTestUser(`visibility-status-server-viewer-${Date.now()}@test.com`);
    const target = await createTestUser(`visibility-status-server-target-${Date.now()}@test.com`);

    await createSharedServerMembership(viewer.id, target.id);

    const canView = await UserService.canViewUserStatus(viewer.id, target.id);

    assert.strictEqual(canView, true);
  });

  it("canViewUserStatus: returns true for shared private channel membership", async () => {
    const viewer = await createTestUser(`visibility-status-dm-viewer-${Date.now()}@test.com`);
    const target = await createTestUser(`visibility-status-dm-target-${Date.now()}@test.com`);

    await createSharedDmChannel(viewer.id, target.id);

    const canView = await UserService.canViewUserStatus(viewer.id, target.id);

    assert.strictEqual(canView, true);
  });
});
