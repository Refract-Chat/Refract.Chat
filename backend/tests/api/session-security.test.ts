import { describe, it, before, beforeEach, after } from "mocha";
import assert from "node:assert/strict";
import { io } from "socket.io-client";
import { createTestServer, createTestUser, apiFetch } from "../helpers";
import TokenService from "../../src/services/token";
import UserService from "../../src/services/user";

describe("session authorization boundaries", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  let user: Awaited<ReturnType<typeof createTestUser>>;
  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });
  beforeEach(async () => {
    user = await createTestUser("session-user@example.test");
  });

  for (const type of ["LOGIN", "RESET", "VALIDATION", "REFRESH"] as const) {
    it(`rejects ${type} tokens on protected HTTP routes and socket connections`, async () => {
      const { token } = await TokenService.issue(user.id, type);
      const { res, json } = await apiFetch(env.baseUrl, "/user", { token });
      assert.equal(res.status, 401);
      assert.equal(json.error.code, "invalid_token_type");
      await new Promise<void>((resolve, reject) => {
        const socket = io(env.socketUrl, {
          path: "/api/socket.io",
          auth: { token },
          reconnection: false,
          timeout: 3000,
        });
        socket.once("connect", () => {
          socket.disconnect();
          reject(new Error("Non-session token authenticated"));
        });
        socket.once("connect_error", (error) => {
          socket.disconnect();
          try {
            assert.equal(error.message, "unauthorized");
            resolve();
          } catch (error) {
            reject(error);
          }
        });
      });
    });
  }
  for (const role of ["NEW", "DENIED"] as const) {
    it(`rejects existing sessions and refresh tokens after the account becomes ${role}`, async () => {
      const { token: refreshToken } = await TokenService.issue(user.id, "REFRESH");
      await UserService.setInstanceRole(user.id, role);
      assert.equal((await apiFetch(env.baseUrl, "/user", { token: user.token })).res.status, 403);
      assert.equal(
        (await apiFetch(env.baseUrl, "/auth/email/refresh", { method: "POST", body: { refreshToken } })).res.status,
        403,
      );
    });
  }
  it("accepts a valid approved session", async () => {
    assert.equal((await apiFetch(env.baseUrl, "/user", { token: user.token })).res.status, 200);
  });
  it("answers a session check that could not run as a server error, never as a refused session", async () => {
    // clients renew or end a sign-in on "unauthorized"; a database blip says nothing about it
    const validate = TokenService.validate;
    TokenService.validate = async () => {
      throw new Error("the database did not answer");
    };
    try {
      const { res, json } = await apiFetch(env.baseUrl, "/user", { token: user.token });
      assert.equal(res.status, 503);
      assert.equal(json.error.code, "internal_server_error");
    } finally {
      TokenService.validate = validate;
    }
    assert.equal((await apiFetch(env.baseUrl, "/user", { token: user.token })).res.status, 200);
  });
});
