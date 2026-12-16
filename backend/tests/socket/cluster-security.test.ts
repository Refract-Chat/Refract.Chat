import { describe, it, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { Server } from "socket.io";
import { io as client, Socket as ClientSocket } from "socket.io-client";
import { configureSocketCluster } from "../../src/services/socketCluster";
import { bindSocketSession } from "../../src/services/socketSession";
import { socketAuthMiddleware, AuthenticatedSocket } from "../../src/middleware/socketAuth";
import SocketService from "../../src/services/socket";
import TokenService from "../../src/services/token";
import EmailService from "../../src/services/auth/email";
import UserService from "../../src/services/user";
import { createTestUser } from "../helpers";
import database from "../../models";
import { waitForAnyEvent, waitForEvent } from "../socket-helpers";

const event = waitForEvent;
describe("cross-worker session security", () => {
  const servers: { io: Server; server: http.Server; close: () => Promise<void>; url: string }[] = [];
  const clients: ClientSocket[] = [];
  beforeEach(async () => {
    const key = `celreview-test:${randomUUID()}`;
    for (let index = 0; index < 2; index++) {
      const server = http.createServer();
      const io = new Server(server);
      const close = await configureSocketCluster(io, key);
      io.use(socketAuthMiddleware);
      io.on("connection", async (socket: AuthenticatedSocket) => {
        SocketService.addUserSocket(socket.user.id, socket.id, io);
        socket.once("disconnect", () => SocketService.removeUserSocket(socket.id));
        if (await bindSocketSession(socket, 100)) socket.emit("session-ready");
        socket.on("protected-event", () => socket.emit("protected-result"));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      servers.push({ io, server, close, url: `http://127.0.0.1:${(server.address() as any).port}` });
    }
    SocketService.setIO(servers[0].io);
  });
  afterEach(async () => {
    for (const socket of clients.splice(0)) socket.disconnect();
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.io.close(() => resolve()));
      await server.close();
    }
  });
  const connect = async (index: number, token: string) => {
    const socket = client(servers[index].url, {
      auth: { token },
      transports: ["websocket"],
      autoConnect: false,
      reconnection: false,
    });
    clients.push(socket);
    const ready = waitForAnyEvent(socket, ["session-ready", "connect_error"]);
    socket.connect();
    const result = await ready;
    if (result.event === "connect_error") throw result.data;
    return socket;
  };

  it("routes private channel events across workers without exposing them to nonmembers", async () => {
    const member = await createTestUser("cluster-member@example.test");
    const outsider = await createTestUser("cluster-outsider@example.test");
    const memberSocket = await connect(1, member.token);
    const outsiderSocket = await connect(1, outsider.token);
    const channel = await database.Channel.create({ guid: randomUUID(), type: "PRIVATE", createdBy: member.id });
    await database.ChannelMember.create({ channelId: channel.id, userId: member.id });
    let leaked = false;
    outsiderSocket.on("private-message", () => {
      leaked = true;
    });
    const delivered = event(memberSocket, "private-message");
    await SocketService.emitToChannel(channel.id, "private-message", { text: "private" });
    assert.deepEqual(await delivered, { text: "private" });
    const barrier = event(outsiderSocket, "private-message:barrier");
    await SocketService.emitToUser(outsider.id, "private-message:barrier", {});
    await barrier;
    assert.equal(leaked, false);
    assert.deepEqual(await SocketService.getConnectedUserIds([member.id, outsider.id]), [member.id, outsider.id]);
  });

  it("revokes the same session on both workers without disconnecting other sessions", async () => {
    const user = await createTestUser("cluster-revoke@example.test");
    const { token: otherToken } = await TokenService.issue(user.id, "SESSION");
    const a = await connect(0, user.token);
    const b = await connect(1, user.token);
    const other = await connect(1, otherToken);
    const disconnected = [event(a, "disconnect"), event(b, "disconnect")];
    await TokenService.revokeByToken(user.token);
    await Promise.all(disconnected);
    assert.equal(other.connected, true);
  });

  it("password recovery ends every live session on both workers", async () => {
    const user = await createTestUser("cluster-recovery@example.test");
    const a = await connect(0, user.token);
    const b = await connect(1, (await TokenService.issue(user.id, "SESSION")).token);
    const disconnected = [event(a, "disconnect"), event(b, "disconnect")];
    await EmailService.updatePassword(user.id, "new-password", "password");
    await Promise.all(disconnected);
    assert.equal(a.connected, false);
    assert.equal(b.connected, false);
  });

  it("detects token deletion and account denial even if no revocation event arrives", async () => {
    const user = await createTestUser("cluster-fallback@example.test");
    const socket = await connect(1, user.token);
    const disconnected = event(socket, "disconnect");
    const record = await TokenService.findByToken(user.token);
    await database.UserToken.destroy({ where: { id: record.id } });
    await disconnected;
    const second = await connect(1, (await TokenService.issue(user.id, "SESSION")).token);
    const denied = event(second, "disconnect");
    await UserService.setInstanceRole(user.id, "DENIED");
    await denied;
  });

  it("fails closed locally if the shared Redis adapter disconnects", async () => {
    const user = await createTestUser("cluster-redis-loss@example.test");
    const socket = await connect(1, user.token);
    const disconnected = event(socket, "disconnect");
    await servers[1].close();
    await disconnected;
    assert.equal(socket.connected, false);
  });
});
