import { after, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { io as connectSocket } from "socket.io-client";
import { SocketEventType, combineChannelPermissions, parsePermissionMask } from "@refract-chat/sdk";

import { apiFetch, createTestServer, createTestUser, joinServer } from "../helpers";
import { waitForEvent } from "../socket-helpers";
import { waitForSocketHandlers } from "../../src/routes/socket/socket";
import PermissionService from "../../src/services/permission";
import storage from "../../src/redis/redis";

type User = Awaited<ReturnType<typeof createTestUser>>;

describe("private channel member lists after role changes", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let owner: User;
  let observer: User;
  let target: User;
  let serverId: number;
  let channelId: number;
  let accessRoleId: number;
  let memberRoleId: number;

  const api = async (user: User, path: string, method = "GET", body?: unknown) => {
    const result = await apiFetch(env.baseUrl, path, { token: user.token, method, body });
    assert.ok(result.res.status >= 200 && result.res.status < 300, `${method} ${path}: ${JSON.stringify(result.json)}`);
    return result.json;
  };
  const members = () => api(observer, `/channel/${channelId}/members`);

  before(async () => {
    env = await createTestServer();
  });
  beforeEach(async () => {
    owner = await createTestUser("member-list-owner@test.com");
    observer = await createTestUser("member-list-observer@test.com");
    target = await createTestUser("member-list-target@test.com");
    const created = await api(owner, "/server", "POST", { name: "Private members" });
    serverId = created.server.id;
    accessRoleId = created.roles.moderator.id;
    memberRoleId = created.roles.member.id;
    for (const user of [observer, target]) await joinServer(env.baseUrl, serverId, owner.token, user.token);
    await api(owner, `/role/${serverId}/member/${observer.guid}`, "POST", { roleId: accessRoleId });
    const channel = await api(owner, `/channel/server/${serverId}`, "POST", {
      name: "Private room",
      type: "SERVER_TEXT",
      isPrivate: true,
      accessRoleIds: [accessRoleId],
    });
    channelId = channel.channel.id;
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });

  it("does not let a permission read started before the role grant poison the refreshed member list", async () => {
    await storage.permissionCache.invalidateServerMember(serverId, target.id);
    const original = storage.permissionCache.setChannelPermissions.bind(storage.permissionCache);
    let markWaiting!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      markWaiting = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let intercepted = false;
    storage.permissionCache.setChannelPermissions = async (...args: Parameters<typeof original>) => {
      const [server, channel, user] = args;
      if (!intercepted && server === serverId && channel === channelId && user === target.id) {
        intercepted = true;
        markWaiting();
        await held;
      }
      return original(...args);
    };
    const beforeGrant = PermissionService.getUserChannelPermissions(channelId, target.id);
    try {
      await waiting;
      await api(owner, `/role/${serverId}/member/${target.guid}`, "POST", { roleId: accessRoleId });
      release();
      await beforeGrant;
      const fresh = await PermissionService.getUserChannelPermissions(channelId, target.id, true);
      assert.notEqual(fresh, 0n, "the role grants real access, as mention suggestions see it");
      assert.equal(
        (await members()).members.some((user: any) => user.id === target.id),
        true,
      );
    } finally {
      release();
      await beforeGrant;
      storage.permissionCache.setChannelPermissions = original;
    }
  });

  for (const scope of ["channel", "category"] as const) {
    it(`grants blank roles view and react when added to a private ${scope}, preserving explicit edits on resave`, async () => {
      const created = await api(owner, `/role/${serverId}`, "POST", { name: "Blank role" });
      const roleId = created.role.id;
      assert.equal(parsePermissionMask(created.role.defaultChannelPermissionMask), 0n);
      await api(owner, `/role/${serverId}/member/${target.guid}`, "PUT", { roleIds: [roleId] });
      let accessPath = `/channel/server/${serverId}/${channelId}`;
      let overridePath = `/role/${serverId}/channel/${channelId}/role/${roleId}`;
      let overridesPath = `/role/${serverId}/channel/${channelId}/overrides`;
      if (scope === "category") {
        const category = await api(owner, `/channel/server/${serverId}/categories`, "POST", {
          name: "Private category",
        });
        const categoryId = category.category.id;
        accessPath = `/channel/server/${serverId}/categories/${categoryId}`;
        overridePath = `/role/${serverId}/category/${categoryId}/role/${roleId}`;
        overridesPath = `/role/${serverId}/category/${categoryId}/overrides`;
        await api(owner, accessPath, "PATCH", { isPrivate: true, accessRoleIds: [accessRoleId] });
        const channel = await api(owner, `/channel/server/${serverId}`, "POST", {
          name: "Inherited private room",
          type: "SERVER_TEXT",
          categoryId,
        });
        channelId = channel.channel.id;
      }
      assert.equal(
        (await members()).members.some((user: any) => user.id === target.id),
        false,
      );
      await api(owner, accessPath, "PATCH", { accessRoleIds: [accessRoleId, roleId] });
      const initial = (await api(owner, overridesPath)).overrides.find((entry: any) => entry.roleId === roleId);
      const expected = combineChannelPermissions("view_channel", "add_reactions");
      assert.equal(parsePermissionMask(initial.allowPermissionMask), expected);
      assert.equal(parsePermissionMask(initial.denyPermissionMask), 0n);
      const list = await members();
      assert.ok(list.members.some((user: any) => user.id === target.id));
      assert.equal(parsePermissionMask(list.permissions.byMemberId[target.id].channelPermissionMask), expected);
      const posted = await api(owner, `/message/channel/${channelId}`, "POST", { content: "React to this message" });
      const history = await api(target, `/message/channel/${channelId}`);
      assert.ok(history.items.some((message: any) => message.id === posted.message.id));
      await api(target, `/message/channel/${channelId}/${posted.message.id}/reactions`, "PUT", { emoji: "👍" });
      const send = await apiFetch(env.baseUrl, `/message/channel/${channelId}`, {
        token: target.token,
        method: "POST",
        body: { content: "not granted by access selection" },
      });
      assert.equal(send.res.status, 403, "other CRUD permissions remain opt-in");
      await api(owner, overridePath, "PATCH", { allow: { view_channel: true }, deny: { add_reactions: true } });
      await api(owner, accessPath, "PATCH", { accessRoleIds: [accessRoleId, roleId] });
      const saved = (await api(owner, overridesPath)).overrides.find((entry: any) => entry.roleId === roleId);
      assert.equal(parsePermissionMask(saved.allowPermissionMask), combineChannelPermissions("view_channel"));
      assert.equal(parsePermissionMask(saved.denyPermissionMask), combineChannelPermissions("add_reactions"));
      const after = await members();
      assert.equal(
        parsePermissionMask(after.permissions.byMemberId[target.id].channelPermissionMask),
        combineChannelPermissions("view_channel"),
      );
    });
  }

  for (const route of ["individual assignment", "member role replacement", "role member replacement"] as const) {
    it(`refreshes an existing observer's list after ${route}, including revocation`, async () => {
      const socket = connectSocket(env.socketUrl, {
        path: "/api/socket.io",
        auth: { token: observer.token },
        transports: ["websocket"],
        autoConnect: false,
        reconnection: false,
      });
      const connected = waitForEvent(socket, "connect", 20_000);
      socket.connect();
      try {
        await connected;
        // Prime both the channel member list and the target's denied permission cache.
        assert.equal(
          (await members()).members.some((user: any) => user.id === target.id),
          false,
        );
        const denied = await apiFetch(env.baseUrl, `/channel/${channelId}/members`, { token: target.token });
        assert.equal(denied.res.status, 403);

        const change = async (grant: boolean) => {
          const memberPath = `/role/${serverId}/member/${target.guid}`;
          if (route === "individual assignment") {
            return grant
              ? api(owner, memberPath, "POST", { roleId: accessRoleId })
              : api(owner, `${memberPath}/${accessRoleId}`, "DELETE");
          }
          if (route === "member role replacement") {
            return api(owner, memberPath, "PUT", { roleIds: grant ? [memberRoleId, accessRoleId] : [memberRoleId] });
          }
          return api(owner, `/role/${serverId}/${accessRoleId}/members`, "PUT", {
            userGuids: grant ? [observer.guid, target.guid] : [observer.guid],
          });
        };

        for (const grant of [true, false]) {
          // Fetch at receipt of the real server-wide event, before waiting for the write response.
          const refreshed = waitForEvent(socket, SocketEventType.SERVER_MEMBER_ROLES_UPDATED, 20_000).then(
            async (event) => {
              assert.equal(event.serverId, serverId);
              assert.ok(event.members.some((member: any) => member.userId === target.id));
              return members();
            },
          );
          const [, list] = await Promise.all([change(grant), refreshed]);
          assert.equal(
            list.members.some((user: any) => user.id === target.id),
            grant,
          );
          const access = await apiFetch(env.baseUrl, `/channel/${channelId}/members`, { token: target.token });
          assert.equal(access.res.status, grant ? 200 : 403);
        }
      } finally {
        socket.disconnect();
        await waitForSocketHandlers();
      }
    });
  }
});
