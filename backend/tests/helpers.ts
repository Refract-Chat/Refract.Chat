import { mountHealth } from "../src/routes/health";
import express, { Express } from "express";
import http from "http";
import { Server as SocketIOServer } from "socket.io";
import { JSON_PAYLOAD_LIMIT_BYTES } from "@refract-chat/sdk";

import errorHandler from "../src/middleware/errors";

import { apiRouter } from "../src/routes/api-v1";
import { mountFederation } from "../src/routes/federation";
import { mountPackagedActivities } from "../src/routes/activities";
import { socketAuthMiddleware } from "../src/middleware/socketAuth";
import { setupSocketHandlers } from "../src/routes/socket/socket";

import EmailAuthService from "../src/services/auth/email";
import TokenService from "../src/services/token";
import SocketService from "../src/services/socket";
import ConfigLibrary from "../src/lib/config";
import UserService from "../src/services/user";
import ServerMemberService from "../src/services/serverMember";
import database from "../models";
import { hashPassword } from "../src/lib/utils";
import { trustProxyMiddleware, securityHeaders, productionSecurityMiddleware } from "../src/middleware/security";

const getRedisStorage = () => require("../src/redis/redis").default;

export const createTestServer = async (): Promise<{
  app: Express;
  httpServer: http.Server;
  io: SocketIOServer;
  baseUrl: string;
  socketUrl: string;
}> => {
  // Initialize config service - must be first as other services depend on it
  try {
    ConfigLibrary.initialize();
  } catch (error) {
    console.error("Failed to initialize ConfigService:", error);
    throw error;
  }

  // connect to mock redis
  const redis = getRedisStorage();
  await redis.connect();

  return new Promise((resolve) => {
    const app = express();
    const httpServer = http.createServer(app);
    const io = new SocketIOServer(httpServer, {
      path: "/api/socket.io",
      maxHttpBufferSize: JSON_PAYLOAD_LIMIT_BYTES,
      cors: { origin: "*" },
    });

    app.locals.io = io;
    SocketService.setIO(io);
    io.use(socketAuthMiddleware);
    setupSocketHandlers(io);

    // mimic real server stack so request.clientIp/userAgent get populated
    mountPackagedActivities(app);
    app.use(trustProxyMiddleware);
    app.use(securityHeaders);
    app.use(productionSecurityMiddleware);

    mountHealth(app);
    app.use("/api/v1", apiRouter);
    mountFederation(app);
    app.use(errorHandler);

    httpServer.listen(0, () => {
      const port = (httpServer.address() as any).port;
      resolve({
        app,
        httpServer,
        io,
        baseUrl: `http://localhost:${port}/api/v1`,
        socketUrl: `http://localhost:${port}`,
      });
    });
  });
};

/** Run with these environment variables set (such as S3_TEST_ENVIRONMENT), then put the old ones back. */
export const withEnvironment = async <T>(variables: Record<string, string>, callback: () => Promise<T>): Promise<T> => {
  const original = Object.fromEntries(Object.keys(variables).map((name) => [name, process.env[name]]));
  try {
    Object.assign(process.env, variables);
    ConfigLibrary.reloadEnvironmentForTests();
    return await callback();
  } finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    ConfigLibrary.reloadEnvironmentForTests();
  }
};

/** Save instance settings (CONFIG_KEYS) as an admin would; the database is cleared after each test. */
export const setTestConfig = (values: Record<string, unknown>, removeProviders: string[] = []) =>
  ConfigLibrary.update(values, removeProviders, { userId: null, role: "ADMIN" });

// generate a test token for a given User Id (5 minutes)
export const generateTestToken = async (userId: number): Promise<string> => {
  const tokenData = await TokenService.issue(userId, "SESSION", 60 * 5).then((token) => token);

  return tokenData.token;
};

// a whole sign-in, as logging in makes one: a refresh token, and a session tied to it
export const createTestLogin = async (
  userId: number,
  options: { persistent?: boolean } = {},
): Promise<{ token: string; refreshToken: string }> => TokenService.issueLogin(userId, options);

// Fixture creation is not a registration test. Reuse a real, production-cost
// hash for each fixture password instead of spending ~250ms per user on bcrypt.
// Registration/password tests call the real service or HTTP endpoint directly.
const fixturePasswords = new Map<string, Promise<string>>();

export const createTestUser = async (
  email: string,
  password = "password",
): Promise<{ id: number; guid: string; username: string; token: string }> => {
  ConfigLibrary.initialize();
  if (process.env.NODE_ENV !== "test") throw new Error("Test users require NODE_ENV=test");
  let passwordHash = fixturePasswords.get(password);
  if (!passwordHash) {
    passwordHash = hashPassword(password);
    fixturePasswords.set(password, passwordHash);
  }
  const methodSecret = await passwordHash;
  const auth = await UserService.createLocalUser(
    email.split("@")[0],
    { instanceRole: ConfigLibrary.getAuthConfig().adminApprovalRequired ? "NEW" : "USER" },
    { method: "email", methodIdent: email, methodSecret },
  );
  await EmailAuthService.joinDefaultServer(auth.id);
  const userToken = await generateTestToken(auth.id);
  return { id: auth.id, guid: auth.guid, username: auth.username, token: userToken };
};

/** put someone in a server directly, without the API's announcements; the API only invites friends */
export const addTestMember = (serverId: number, userId: number) => ServerMemberService.addMember(serverId, userId);

/** someone joins a server the way anyone can: its owner makes a link, and they use it */
export const joinServer = async (baseUrl: string, serverId: number, ownerToken: string, userToken: string) => {
  const made = await apiFetch(baseUrl, `/server/${serverId}/invite-links`, {
    method: "POST",
    token: ownerToken,
    body: { expiresInSeconds: null, maxUses: 1 },
  });
  if (!made.json?.link?.code) throw new Error(`could not make an invite link: ${JSON.stringify(made.json)}`);
  return apiFetch(baseUrl, `/server/invite-links/${made.json.link.code}/join`, {
    method: "POST",
    token: userToken,
    body: {},
  });
};

/** an accepted friendship between two people, without the requests */
export const befriend = (userIdA: number, userIdB: number) =>
  database.Friendship.create({
    guid: `friendship:test.local:${userIdA}-${userIdB}-${Date.now()}-${Math.random()}`,
    initiatorId: userIdA,
    recipientId: userIdB,
    status: "ACCEPTED",
  });

// cleanup function to close redis and clear data
export const cleanupTestData = async (): Promise<void> => {
  const redis = getRedisStorage();
  await redis.close();
};

// helper to make fetch calls against the test server with less boilerplate
export const apiFetch = async (
  baseUrl: string,
  path: string,
  opts: {
    method?: string;
    token?: string;
    body?: any;
    headers?: Record<string, string>;
    redirect?: "follow" | "error" | "manual";
  } = {},
): Promise<{ res: any; buffer: any; json: any }> => {
  const headers: Record<string, string> = {};
  if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;
  if (opts.body) headers["Content-Type"] = "application/json";
  if (opts.headers) Object.assign(headers, opts.headers);

  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || "GET",
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    redirect: opts.redirect,
  });

  const buffer = await res.arrayBuffer();

  // we need to parse the buffer
  let json: any = null;
  try {
    const text = new TextDecoder("utf-8").decode(buffer);
    json = JSON.parse(text);
  } catch (err) {}

  return { res, buffer, json };
};
