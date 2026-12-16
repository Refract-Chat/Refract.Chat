import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { io as connectSocket, Socket } from "socket.io-client";
import { SocketEventType } from "@refract-chat/sdk";

import { apiFetch, createTestServer, createTestUser, joinServer } from "../helpers";
import { waitForEvent } from "../socket-helpers";
import { waitForSocketHandlers } from "../../src/routes/socket/socket";

type User = Awaited<ReturnType<typeof createTestUser>>;

/**
 * Role and access changes are told in parts (see the SDK's role and
 * permission events): everyone hears about roles and who holds them, and only
 * the members whose access may have changed hear about their access.
 */
describe("role and access events", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let owner: User;
  let observer: User;
  let target: User;
  let serverId: number;
  let accessRoleId: number;
  let memberRoleId: number;
  const sockets: Socket[] = [];

  const api = async (user: User, path: string, method = "GET", body?: unknown) => {
    const result = await apiFetch(env.baseUrl, path, { token: user.token, method, body });
    assert.ok(result.res.status >= 200 && result.res.status < 300, `${method} ${path}: ${JSON.stringify(result.json)}`);
    return result.json;
  };

  const connect = async (user: User) => {
    const socket = connectSocket(env.socketUrl, {
      path: "/api/socket.io",
      auth: { token: user.token },
      transports: ["websocket"],
      autoConnect: false,
      reconnection: false,
    });
    sockets.push(socket);
    const connected = waitForEvent(socket, "connect", 20_000);
    socket.connect();
    await connected;
    // the connection's own membership recheck has run
    await waitForSocketHandlers();
    return socket;
  };

  /** every event of a kind a socket receives from now on */
  const record = (socket: Socket, event: string) => {
    const received: any[] = [];
    socket.on(event, (data) => received.push(data));
    return received;
  };

  before(async () => {
    env = await createTestServer();
  });
  beforeEach(async () => {
    owner = await createTestUser("access-events-owner@test.com");
    observer = await createTestUser("access-events-observer@test.com");
    target = await createTestUser("access-events-target@test.com");
    const created = await api(owner, "/server", "POST", { name: "Access events" });
    serverId = created.server.id;
    accessRoleId = created.roles.moderator.id;
    memberRoleId = created.roles.member.id;
    for (const user of [observer, target]) await joinServer(env.baseUrl, serverId, owner.token, user.token);
  });
  afterEach(async () => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
    await waitForSocketHandlers();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });

  it("tells every member who holds a role, and only that member about their access", async () => {
    const observerSocket = await connect(observer);
    const targetSocket = await connect(target);
    const observerAccess = record(observerSocket, SocketEventType.USER_PERMISSIONS_CHANGED);

    const memberRoles = waitForEvent(observerSocket, SocketEventType.SERVER_MEMBER_ROLES_UPDATED);
    const targetAccess = waitForEvent(targetSocket, SocketEventType.USER_PERMISSIONS_CHANGED);
    await api(owner, `/role/${serverId}/member/${target.guid}`, "POST", { roleId: accessRoleId });

    const roles = await memberRoles;
    assert.equal(roles.serverId, serverId);
    const targetRoles = roles.members.find((member: any) => member.userId === target.id);
    assert.ok(targetRoles?.roles.some((role: any) => role.id === accessRoleId));
    assert.deepEqual(await targetAccess, { serverId, visible: true });

    // a later event to the observer arrives after anything sent before it
    const renamed = waitForEvent(observerSocket, SocketEventType.SERVER_ROLES_UPDATED);
    await api(owner, `/role/${serverId}/${memberRoleId}`, "PATCH", { name: "Renamed" });
    const list = await renamed;
    assert.ok(list.roles.some((role: any) => role.id === memberRoleId && role.name === "Renamed"));
    assert.deepEqual(observerAccess, [], "the observer's own access did not change");
  });

  it("sends a server's events to someone who joined while connected, and stops when they leave", async () => {
    const newcomer = await createTestUser("access-events-newcomer@test.com");
    const newcomerSocket = await connect(newcomer);
    const observerSocket = await connect(observer);

    await joinServer(env.baseUrl, serverId, owner.token, newcomer.token);
    const updated = waitForEvent(newcomerSocket, SocketEventType.SERVER_UPDATED);
    await api(owner, `/server/${serverId}`, "PATCH", { name: "Renamed server" });
    assert.equal((await updated).server.name, "Renamed server");

    await api(newcomer, `/server/${serverId}/leave`, "DELETE");
    const afterLeaving = record(newcomerSocket, SocketEventType.SERVER_UPDATED);
    const observed = waitForEvent(observerSocket, SocketEventType.SERVER_UPDATED);
    await api(owner, `/server/${serverId}`, "PATCH", { name: "Renamed again" });
    await observed;
    // the observer's copy is out; give the newcomer's the same time it would take
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(afterLeaving, []);
  });
});
