import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mock } from "node:test";
import { socketAuthMiddleware, type AuthenticatedSocket } from "../../src/middleware/socketAuth";
import { bindSocketSession } from "../../src/services/socketSession";
import TokenService from "../../src/services/token";
import { createTestUser } from "../helpers";

it("disconnects an idle authenticated socket exactly at session expiry", async () => {
  const user = await createTestUser("session-expiry@example.test");
  const record = await TokenService.findByToken(user.token);
  const now = Date.now();
  const socket = Object.assign(new EventEmitter(), {
    connected: true,
    handshake: { auth: { token: user.token } },
    sessionGuid: record.guid,
    sessionExpiresAt: now + 60_000,
    data: {},
    join: async () => {},
    use: () => {},
    disconnect() {
      socket.connected = false;
      socket.emit("disconnect");
    },
  });
  const revoked: unknown[] = [];
  socket.on("session:revoked", (event) => revoked.push(event));
  // Exercise the actual expiry timer after a valid session is established;
  // advancing time never gives a loaded runner a two-second handshake deadline.
  mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  try {
    assert.equal(await bindSocketSession(socket as unknown as AuthenticatedSocket), true);
    mock.timers.tick(59_999);
    assert.equal(socket.connected, true);
    assert.deepEqual(revoked, []);
    mock.timers.tick(1);
    assert.equal(socket.connected, false);
    assert.deepEqual(revoked, [{ reason: "session_expired_or_revoked" }]);
  } finally {
    socket.disconnect();
    mock.timers.reset();
  }
});

it("keeps the session when a recheck fails to run, and ends it when the token is gone", async () => {
  const user = await createTestUser("session-recheck-error@example.test");
  const record = await TokenService.findByToken(user.token);
  const socket = Object.assign(new EventEmitter(), {
    connected: true,
    handshake: { auth: { token: user.token } },
    sessionGuid: record.guid,
    sessionExpiresAt: Date.now() + 60_000,
    data: {},
    join: async () => {},
    use: () => {},
    disconnect() {
      if (!socket.connected) return;
      socket.connected = false;
      socket.emit("disconnect");
    },
  });
  const revoked: unknown[] = [];
  socket.on("session:revoked", (event) => revoked.push(event));
  try {
    assert.equal(await bindSocketSession(socket as unknown as AuthenticatedSocket, 10), true);
    // a database blip is not a revocation
    const failing = mock.method(TokenService, "validate", async () => {
      throw new Error("connection pool timeout");
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    failing.mock.restore();
    assert.equal(socket.connected, true);
    assert.deepEqual(revoked, []);

    await TokenService.revokeById(record.id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(socket.connected, false);
    assert.deepEqual(revoked, [{ reason: "session_expired_or_revoked" }]);
  } finally {
    socket.disconnect();
  }
});

it("reports a failed handshake check as unavailable rather than a bad token", async () => {
  const failing = mock.method(TokenService, "validate", async () => {
    throw new Error("connection pool timeout");
  });
  try {
    const socket = {
      conn: { remoteAddress: "127.0.0.1" },
      handshake: { address: "127.0.0.1", auth: { token: "anything" }, headers: {} },
      data: {},
    };
    const error = await new Promise<Error | undefined>((resolve) => {
      void socketAuthMiddleware(socket as unknown as AuthenticatedSocket, resolve);
    });
    assert.equal(error?.message, "service_unavailable");
  } finally {
    failing.mock.restore();
  }
});
