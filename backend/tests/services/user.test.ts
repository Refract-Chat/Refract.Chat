import { describe, it } from "mocha";
import assert from "node:assert/strict";

import database from "../../models/index.js";

import UserService from "../../src/services/user";
import EmailUserAuthService from "../../src/services/auth/email";
import ConfigLibrary from "../../src/lib/config";
import SocketService from "../../src/services/socket";
import { SocketEventType } from "@refract-chat/sdk";
import { generateGuid } from "../../src/lib/utils";

const { Server, ServerMember, ServerMemberRole } = database;
ConfigLibrary.initialize();

describe("user service", () => {
  it("happy path", async () => {
    // create admin user with password
    await EmailUserAuthService.createEmailAuth("admin@example.org", "password");

    // user and auth method should exist
    const authMethod = await EmailUserAuthService.findAuthMethodByEmail("admin@example.org");
    assert(authMethod, "Auth method should be created");
    assert.strictEqual(authMethod.methodIdent, "admin@example.org", "Auth method should have correct email");

    const userAuthMethod = await EmailUserAuthService.findEmailAuthMethodForUserId(authMethod.userId);
    assert(userAuthMethod, "User should be created");
    assert.strictEqual(userAuthMethod.methodIdent, "admin@example.org", "User should have correct username");

    // there should be a user wiht the right name
    const userByGuid = await UserService.getByGuid(userAuthMethod.user.guid);
    assert(userByGuid, "User should be retrievable by GUID");
    assert.strictEqual(userByGuid.username, "admin", "User retrieved by GUID should have correct username");

    // login with correct password should succeed
    const loggedInUser = await EmailUserAuthService.loginAuthPair("admin@example.org", "password");
    assert(loggedInUser, "Login should succeed with correct password");
    assert.strictEqual(loggedInUser.id, userAuthMethod.id, "Logged in user should match created user");

    // login with wrong password should fail
    try {
      await EmailUserAuthService.loginAuthPair("admin@example.org", "wrongpassword");
      assert.fail("Login should fail with wrong password");
    } catch (error: any) {
      assert.strictEqual(
        error.message,
        "Invalid email or password",
        "Error message should indicate invalid credentials",
      );
    }

    await assert.rejects(
      () => EmailUserAuthService.loginAuthPair("missing@example.org", "password"),
      /Invalid email or password/,
    );
  });

  it("createEmailAuth validates required inputs and duplicate email", async () => {
    await assert.rejects(() => EmailUserAuthService.createEmailAuth("", "password"), /Email is required/);
    await assert.rejects(() => EmailUserAuthService.createEmailAuth("valid@example.org", ""), /Password is required/);
    await assert.rejects(
      () => EmailUserAuthService.createEmailAuth("not-an-email", "password"),
      /Invalid email format/,
    );

    await EmailUserAuthService.createEmailAuth("duplicate@example.org", "password");
    await assert.rejects(
      () => EmailUserAuthService.createEmailAuth("duplicate@example.org", "password"),
      (error: any) => error.code === "email_taken" && error.status === 409,
    );
  });

  it("password reset service flow", async () => {
    const email = "resetflow@test.com";
    const password = "origpass";

    const user = await EmailUserAuthService.createEmailAuth(email, password);

    // request a reset token with dummy ip/userAgent
    const token = await EmailUserAuthService.requestPasswordReset(email, "1.2.3.4", "mocha-agent");
    assert.ok(token, "reset token should be generated");

    // decode token and verify embedded payload
    const jwt = require("jsonwebtoken");
    const secret = process.env.JWT_SECRET;
    const decoded: any = jwt.verify(token!, secret, { algorithms: ["HS256"] });
    assert.strictEqual(decoded.ip, "1.2.3.4");
    assert.strictEqual(decoded.userAgent, "mocha-agent");

    // perform proper reset
    const ok = await EmailUserAuthService.updatePassword(user.id, "newpass");
    assert.ok(ok, "updatePassword should return true");

    // ensure new password works
    const logged = await EmailUserAuthService.loginAuthPair(email, "newpass");
    assert.ok(logged, "login should succeed with new password");

    // now block future resets
    await EmailUserAuthService.blockResets(user.id, 1); // 1 day

    const token2 = await EmailUserAuthService.requestPasswordReset(email);
    assert.strictEqual(token2, null, "no token should be issued while blocked");

    const token3 = await EmailUserAuthService.requestPasswordReset("unknown@example.org");
    assert.strictEqual(token3, null, "unknown email should not receive a reset token");
  });

  it("user registration joins default server with correct role", async () => {
    // create a test server without default role first
    const server = await Server.create({
      guid: "srv-test-default",
      name: "Default Test Server",
    });

    // create a role for this server
    const role = await database.ServerRole.create({
      guid: generateGuid("role"),
      serverId: server.id,
      name: "Member",
      serverPermissionMask: "0",
      defaultChannelPermissionMask: "0",
      position: 0,
    });

    // now update server with the default role
    await server.update({ defaultRoleId: role.id });

    const originalGetServerConfig = ConfigLibrary.getServerConfig;
    const originalEmitToServer = SocketService.emitToServer;
    const toServers: any[][] = [];
    try {
      (ConfigLibrary as any).getServerConfig = () => ({
        joinDefaultServer: true,
        defaultServerId: server.id,
        usersCanCreateServers: true,
      });
      SocketService.emitToServer = async (...args: any[]) => {
        toServers.push(args);
      };

      // create user via registration
      const user = await EmailUserAuthService.createEmailAuth(`jointest${Date.now()}@example.org`, "password");

      // the server's existing members are told, so their member lists include the newcomer
      const joined = toServers.filter(([, event]) => event === SocketEventType.SERVER_MEMBER_JOINED);
      assert.equal(joined.length, 1);
      assert.equal(joined[0][0], server.id);
      assert.equal(joined[0][2].user.id, user.id);
      assert.equal(joined[0][2].member.userId, user.id);

      // Registration itself must join the server. Calling joinDefaultServer here
      // would conceal a broken registration path.
      const serverMember = await ServerMember.findOne({
        where: { serverId: server.id, userId: user.id },
      });

      assert.ok(serverMember, "user should be a server member");

      // check that user has the default role
      const memberRole = await ServerMemberRole.findOne({
        where: {
          serverId: server.id,
          serverMemberId: serverMember!.id,
          userId: user.id,
          roleId: server.defaultRoleId,
        },
      });

      assert.ok(memberRole, "user should have the default role");
      assert.strictEqual(memberRole!.roleId, role.id, "user should have the correct role id");

      // running again should not create duplicates
      await EmailUserAuthService.joinDefaultServer(user.id);
      const serverMemberCount = await ServerMember.count({
        where: { serverId: server.id, userId: user.id },
      });
      assert.strictEqual(serverMemberCount, 1);
      assert.equal(toServers.filter(([, event]) => event === SocketEventType.SERVER_MEMBER_JOINED).length, 1);
    } finally {
      (ConfigLibrary as any).getServerConfig = originalGetServerConfig;
      SocketService.emitToServer = originalEmitToServer;
    }
  });

  it("joinDefaultServer is a no-op when defaultServerId is missing", async () => {
    const originalGetServerConfig = ConfigLibrary.getServerConfig;
    try {
      (ConfigLibrary as any).getServerConfig = () => ({
        joinDefaultServer: true,
        usersCanCreateServers: true,
      });

      const user = await EmailUserAuthService.createEmailAuth(`join-default-missing-${Date.now()}@example.org`, "pass");
      await EmailUserAuthService.joinDefaultServer(user.id);

      const memberships = await ServerMember.count({ where: { userId: user.id } });
      assert.strictEqual(memberships, 0);
    } finally {
      (ConfigLibrary as any).getServerConfig = originalGetServerConfig;
    }
  });
});
