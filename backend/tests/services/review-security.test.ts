import { describe, it, before, after } from "mocha";
import assert from "node:assert/strict";
import { createTestServer, createTestUser, apiFetch } from "../helpers";
import ConfigLibrary from "../../src/lib/config";
import TokenService from "../../src/services/token";
import UserService from "../../src/services/user";
import OAuthStateStore from "../../src/redis/oauthState";
import redis from "../../src/redis/redis";
import database from "../../models";
import { hashPassword, verifyPassword } from "../../src/lib/utils";
import { buildContentSecurityPolicy, voiceServerOrigins } from "../../src/lib/contentSecurityPolicy";
import { getPasswordResetHtml, getEmailVerificationHtml, getEmailChangeHtml } from "../../src/lib/emailTemplates";
import { appLogger } from "../../src/middleware/logging";

describe("review security regressions", () => {
  let env: Awaited<ReturnType<typeof createTestServer>>;
  before(async () => {
    env = await createTestServer();
  });
  after(() => {
    env.io.close();
    env.httpServer.close();
  });

  it("consumes an OAuth state only once under concurrent callbacks", async () => {
    const store = new OAuthStateStore(redis);
    const state = await store.generateState("test-provider");
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => store.validateAndClear(state, "test-provider")),
    );
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected").length, 4);
  });

  it("does not allow extra JWT claims to override token identity or purpose", async () => {
    const user = await createTestUser("reserved-claims@example.test");
    const { token } = await TokenService.issue(user.id, "RESET", undefined, undefined, {
      type: "SESSION",
      userId: user.id + 1,
      guid: "forged",
    });
    const payload = await TokenService.validate(token);
    assert.equal(payload?.type, "RESET");
    assert.equal(payload?.userId, user.id);
    assert.notEqual(payload?.guid, "forged");
    await database.UserToken.update({ tokenType: "SESSION" }, { where: { guid: payload!.guid } });
    assert.equal(await TokenService.validate(token), null);
  });

  it("enforces closed and invite-only registration before creating an account", async () => {
    const original = ConfigLibrary.getAuthConfig;
    const config = original.call(ConfigLibrary);
    try {
      for (const registrationPolicy of ["closed", "invite-only"] as const) {
        ConfigLibrary.getAuthConfig = () => ({ ...config, registrationPolicy });
        const { res, json } = await apiFetch(env.baseUrl, "/auth/email/register", {
          method: "POST",
          body: { email: "closed@example.test", password: "example-password" },
        });
        assert.equal(res.status, 403);
        assert.match(json.error.message, /registration is disabled/i);
      }
      assert.equal(await database.User.count(), 0);
    } finally {
      ConfigLibrary.getAuthConfig = original;
    }
  });

  it("resolves an exact user GUID without disclosing a stranger's private profile", async () => {
    const viewer = await createTestUser("viewer@example.test");
    const target = await createTestUser("directory-target@example.test");
    await database.User.update(
      { bio: "friends-only biography", statusMessage: "private status", searchVisibility: "everyone" },
      { where: { id: target.id } },
    );
    const matches = await UserService.searchUsers(target.guid, viewer.id);
    assert.equal(matches[0].id, target.id);
    const serialized = JSON.stringify(matches);
    assert.ok(!serialized.includes("friends-only biography"));
    assert.ok(!serialized.includes("directory-target@example.test"));
    assert.ok(!serialized.includes("private status"));
  });

  it("serves private account details without copying profiles or sign-in addresses into debug logs", async () => {
    const user = await createTestUser("debug-private@example.test");
    const privatePreference = "private-preference-marker";
    const privateStatus = "private-status-marker";
    await database.User.update(
      { preferences: JSON.stringify({ privatePreference }), statusMessage: privateStatus },
      { where: { id: user.id } },
    );
    const entries: unknown[][] = [];
    const original = appLogger.debug;
    appLogger.debug = (message, ...extra) => {
      entries.push([message, ...extra]);
      return original(message, ...extra);
    };
    try {
      const current = await apiFetch(env.baseUrl, "/user", { token: user.token });
      const profile = await apiFetch(env.baseUrl, `/user/${user.guid}/profile`, { token: user.token });
      assert.equal(current.res.status, 200);
      assert.equal(current.json.user.preferences.privatePreference, privatePreference);
      assert.equal(profile.res.status, 200);
      assert.equal(profile.json.profile.user.statusMessage, privateStatus);
    } finally {
      appLogger.debug = original;
    }
    assert.ok(entries.some(([message]) => message === "Fetched current user info"));
    const logged = JSON.stringify(entries);
    for (const value of ["debug-private@example.test", privatePreference, privateStatus]) {
      assert.ok(!logged.includes(value), "debug logging must contain identifiers rather than private account data");
    }
  });

  it("rejects passwords that bcrypt would silently truncate, counting UTF-8 bytes", async () => {
    await assert.rejects(() => hashPassword("a".repeat(73)), /72 UTF-8 bytes/);
    await assert.rejects(() => hashPassword("é".repeat(37)), /72 UTF-8 bytes/);
    const password = "é".repeat(36);
    assert.equal(await verifyPassword(password, await hashPassword(password)), true);
  });

  it("escapes user-controlled HTML in every account email template", () => {
    const name = '<img src=x onerror="alert(1)">';
    for (const html of [
      getPasswordResetHtml("https://example.test/reset?a=1&b=2", "https://example.test/details", name, name),
      getEmailVerificationHtml("https://example.test/verify", name, name),
      getEmailChangeHtml("https://example.test/change", name, name),
    ]) {
      assert.ok(!html.includes(name));
      assert.equal((html.match(/<img\b/g) ?? []).length, 1, "only the fixed brand logo is rendered");
      assert.ok(html.includes("&lt;img"));
      assert.ok(html.includes("&quot;"));
    }
  });

  it("explains invalid registration input without exposing internal errors", async () => {
    const { res, json } = await apiFetch(env.baseUrl, "/auth/email/register", {
      method: "POST",
      body: { email: "invalid", password: "example-password" },
    });
    assert.equal(res.status, 400);
    assert.match(json.error.message, /email/i);
    assert.equal(json.error.stack, undefined);
  });

  it("is ready once the database and Redis answer", async () => {
    const res = await fetch(`${env.baseUrl.replace(/\/api\/v1$/, "")}/health/ready`);
    assert.equal(res.status, 200);
    assert.equal(await res.json(), "OK");
  });

  it("gives the app's calls the camera, microphone and screen share, and switches the rest off", async () => {
    const res = await fetch(`${env.baseUrl.replace(/\/api\/v1$/, "")}/health`);
    const policy = res.headers.get("permissions-policy") ?? "";
    assert.match(policy, /camera=\(self\)/);
    assert.match(policy, /microphone=\(self\)/);
    assert.match(policy, /display-capture=\(self\)/);
    assert.match(policy, /geolocation=\(\)/);
  });
});

describe("content security policy", () => {
  const directive = (policy: string, name: string) =>
    policy
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${name} `)) ?? "";

  it("allows no inline script or eval, only compiling WebAssembly", () => {
    const policy = buildContentSecurityPolicy("wss://voice.example.test");
    const scripts = directive(policy, "script-src");
    assert.equal(scripts, "script-src 'self' 'wasm-unsafe-eval'");
    assert.doesNotMatch(policy, /'unsafe-eval'/);
    assert.equal(directive(policy, "object-src"), "object-src 'none'");
    assert.equal(directive(policy, "base-uri"), "base-uri 'self'");
    assert.equal(directive(policy, "frame-ancestors"), "frame-ancestors 'none'");
    // media plays from this origin or a blob fetched with the session, never another site
    assert.equal(directive(policy, "media-src"), "media-src 'self' blob:");
    // fonts ship with the app, so no font host is allowed, and no font is fetched from one
    assert.equal(directive(policy, "font-src"), "font-src 'self'");
    assert.equal(directive(policy, "style-src"), "style-src 'self' 'unsafe-inline'");
    assert.doesNotMatch(policy, /fonts\.(googleapis|gstatic)\.com/);
    // images come from this origin, blob and data URLs, and the GIF hosts: no other site
    assert.equal(directive(policy, "img-src"), "img-src 'self' blob: data: https: https://static.klipy.com");
  });

  it("adds the voice servers of instances this one federates with, once each", () => {
    assert.equal(
      directive(
        buildContentSecurityPolicy(
          "wss://voice.example.test",
          [],
          ["wss://livekit.other.example", "wss://voice.example.test"],
        ),
        "connect-src",
      ),
      "connect-src 'self' blob: https://static.klipy.com wss://voice.example.test https://voice.example.test wss://livekit.other.example https://livekit.other.example",
    );
  });

  it("connects only to this origin and its blobs, GIF media and the configured voice server", () => {
    assert.equal(
      directive(buildContentSecurityPolicy("wss://voice.example.test:7880/rtc"), "connect-src"),
      "connect-src 'self' blob: https://static.klipy.com wss://voice.example.test:7880 https://voice.example.test:7880",
    );
    assert.deepEqual(voiceServerOrigins("ws://localhost:7866"), ["ws://localhost:7866", "http://localhost:7866"]);
    for (const value of [undefined, null, "", "not a url", "javascript:alert(1)", "ftp://voice.example.test"]) {
      assert.deepEqual(voiceServerOrigins(value as any), [], String(value));
    }
    assert.equal(
      directive(buildContentSecurityPolicy(null), "connect-src"),
      "connect-src 'self' blob: https://static.klipy.com",
    );
  });

  it("adds the instance's gifgooder host for its GIFs, and only that", () => {
    const policy = buildContentSecurityPolicy(null, [], [], ["https://gif.example.test"]);
    assert.equal(
      directive(policy, "img-src"),
      "img-src 'self' blob: data: https: https://static.klipy.com https://gif.example.test",
    );
    assert.equal(
      directive(policy, "connect-src"),
      "connect-src 'self' blob: https://static.klipy.com https://gif.example.test",
    );
  });

  it("frames nothing but this origin, until activities are registered", () => {
    assert.equal(directive(buildContentSecurityPolicy(null), "frame-src"), "");
    assert.equal(
      directive(buildContentSecurityPolicy(null, ["https://chess.example.org"]), "frame-src"),
      "frame-src 'self' https://chess.example.org",
    );
  });

  it("is what the server sends, with the old XSS filter turned off", async () => {
    const { httpServer, baseUrl } = await createTestServer();
    try {
      const { res } = await apiFetch(baseUrl, "/instance");
      const policy = res.headers.get("content-security-policy") ?? "";
      assert.equal(policy, buildContentSecurityPolicy(process.env.LIVEKIT_PUBLIC_URL));
      assert.match(directive(policy, "connect-src"), /wss:\/\/test\.public\.example\.org/);
      assert.equal(res.headers.get("x-xss-protection"), "0");
    } finally {
      httpServer.close();
    }
  });
});
