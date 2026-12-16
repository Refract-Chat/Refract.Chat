import { describe, it, before, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";
import { mock } from "node:test";
import http from "node:http";

import { io as ioClient } from "socket.io-client";

import { createTestServer, createTestUser, apiFetch } from "../helpers";
import UserService from "../../src/services/user";
import IpBanService, { parseAddress } from "../../src/services/ipBan";
import database from "../../models";
import { forwardedClientHeader, resolveClientIp } from "../../src/middleware/security";
import { normalizeIp } from "../../src/lib/ipAddress";
import { appLogger } from "../../src/middleware/logging";

const LOOPBACK_REFUSAL = /Loopback addresses belong to this server/;

let httpServer: http.Server;
let baseUrl: string;
let socketUrl: string;

let admin: { id: number; guid: string; username: string; token: string };
let moderator: { id: number; guid: string; username: string; token: string };
let member: { id: number; guid: string; username: string; token: string };

/** the address this test process reaches the server from, as the server records it */
async function ownAddress(): Promise<string> {
  await apiFetch(baseUrl, "/user", { token: admin.token });
  const { json } = await apiFetch(baseUrl, `/admin/users/${admin.guid}/ips`, { token: admin.token });
  assert.strictEqual(json.addresses.length, 1, "the admin's request recorded its address");
  return json.addresses[0].address;
}

function connect(token: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = ioClient(socketUrl, { path: "/api/socket.io", auth: { token }, transports: ["websocket"] });
    socket.on("connect", () => {
      socket.disconnect();
      resolve("connected");
    });
    socket.on("connect_error", (error) => {
      socket.disconnect();
      resolve(error.message);
    });
  });
}

describe("instance IP bans", () => {
  before(async () => {
    ({ httpServer, baseUrl, socketUrl } = await createTestServer());
  });

  beforeEach(async () => {
    admin = await createTestUser("ipban-admin@test.com");
    moderator = await createTestUser("ipban-mod@test.com");
    member = await createTestUser("ipban-member@test.com");
    await UserService.setInstanceRole(admin.id, "ADMIN");
    await UserService.setInstanceRole(moderator.id, "MOD");
  });

  afterEach(() => IpBanService.invalidate());

  describe("address parsing", () => {
    it("accepts addresses and ranges in canonical form", () => {
      assert.strictEqual(parseAddress("203.0.113.7")?.address, "203.0.113.7");
      assert.strictEqual(parseAddress(" 203.0.113.0/24 ")?.address, "203.0.113.0/24");
      assert.strictEqual(parseAddress("::ffff:203.0.113.7")?.address, "203.0.113.7");
      assert.strictEqual(parseAddress("::ffff:cb00:7107")?.address, "203.0.113.7");
      assert.strictEqual(parseAddress("::ffff:203.0.113.7/120")?.address, "203.0.113.0/24");
      assert.strictEqual(parseAddress("203.0.113.7/24")?.address, "203.0.113.0/24");
      assert.strictEqual(parseAddress("2001:db8:abcd::1/33")?.address, "2001:db8:8000::/33");
      assert.strictEqual(parseAddress("2001:DB8:0:0::1")?.address, "2001:db8::1");
      assert.strictEqual(parseAddress("203.0.113.7/32")?.address, "203.0.113.7", "a full-length prefix is one address");
    });

    it("rejects anything else", () => {
      for (const value of [
        "",
        "localhost",
        "203.0.113",
        "203.0.113.7/33",
        "203.0.113.7/-1",
        "1.2.3.4/8/1",
        "fe80::1%eth0",
        "::ffff:203.0.113.7/95",
        42,
      ])
        assert.strictEqual(parseAddress(value), null, String(value));
    });

    it("only trusts forwarded addresses up to the first untrusted hop", () => {
      const trusted = ["127.0.0.1", "2001:db8::2"];
      assert.strictEqual(resolveClientIp("203.0.113.7", "198.51.100.8", trusted), "203.0.113.7");
      assert.strictEqual(resolveClientIp("::ffff:127.0.0.1", "198.51.100.8, 203.0.113.7", trusted), "203.0.113.7");
      assert.strictEqual(resolveClientIp("127.0.0.1", "203.0.113.7, 2001:db8:0::2", trusted), "203.0.113.7");
      assert.strictEqual(resolveClientIp("127.0.0.1", "203.0.113.7, invalid", trusted), "127.0.0.1");
      assert.strictEqual(resolveClientIp("127.0.0.1", "203.0.113.7", []), "127.0.0.1");
      assert.strictEqual(normalizeIp("0:0:0:0:0:FFFF:7f00:1"), "127.0.0.1");
    });

    it("trusts a proxy by network range so a recreated proxy container keeps working", () => {
      const trusted = ["10.5.0.0/24"];
      assert.strictEqual(resolveClientIp("10.5.0.5", "203.0.113.7", trusted), "203.0.113.7");
      assert.strictEqual(resolveClientIp("::ffff:10.5.0.9", "203.0.113.7", trusted), "203.0.113.7");
      assert.strictEqual(resolveClientIp("10.6.0.5", "203.0.113.7", trusted), "10.6.0.5");
      assert.strictEqual(resolveClientIp("10.5.0.5", "203.0.113.7", ["10.5.0.0/99", "nonsense"]), "10.5.0.5");
      // a stray "/" must not read as /0, trusting every address
      assert.strictEqual(resolveClientIp("10.6.0.5", "203.0.113.7", ["10.5.0.0/", "10.5.0.0/24/1"]), "10.6.0.5");
    });

    it("reports an untrusted peer's forwarded header once, and stops reporting new peers at the cap", () => {
      const warn = mock.method(appLogger, "warn", () => {});
      try {
        // TRUST_PROXY is off in tests, so every peer is untrusted
        const peers = Array.from({ length: 100 }, (_, i) => `198.18.0.${i}`);
        for (const peer of peers) resolveClientIp(peer, "203.0.113.7");
        const reported = warn.mock.callCount();
        assert.ok(reported <= 50, "at most one warning per peer, up to the cap");
        for (const peer of peers) resolveClientIp(peer, "203.0.113.7");
        assert.strictEqual(warn.mock.callCount(), reported, "peers past the cap are not reported on every request");
      } finally {
        warn.mock.restore();
      }
    });

    it("reads X-Real-IP when the configured header is absent", () => {
      const headers: Record<string, string> = { "x-real-ip": "203.0.113.7" };
      assert.strictEqual(
        forwardedClientHeader((name) => headers[name]),
        "203.0.113.7",
      );
      headers["x-forwarded-for"] = "198.51.100.8";
      assert.strictEqual(
        forwardedClientHeader((name) => headers[name]),
        "198.51.100.8",
        "the configured header (X-Forwarded-For by default) wins",
      );
    });
  });

  it("lets an instance admin add, list and lift a ban", async () => {
    const { res, json } = await apiFetch(baseUrl, "/admin/ip-bans", {
      method: "POST",
      token: admin.token,
      body: { address: "203.0.113.0/24", reason: "spam wave" },
    });
    assert.strictEqual(res.status, 200, JSON.stringify(json));
    assert.strictEqual(json.bans[0].address, "203.0.113.0/24");
    assert.strictEqual(json.bans[0].createdByUsername, admin.username);

    const { json: listed } = await apiFetch(baseUrl, "/admin/ip-bans", { token: admin.token });
    assert.deepStrictEqual(
      listed.bans.map((ban: any) => [ban.address, ban.reason]),
      [["203.0.113.0/24", "spam wave"]],
    );

    const { res: duplicate } = await apiFetch(baseUrl, "/admin/ip-bans", {
      method: "POST",
      token: admin.token,
      body: { address: "203.0.113.99/24" },
    });
    assert.strictEqual(duplicate.status, 400);

    const { res: lifted } = await apiFetch(baseUrl, `/admin/ip-bans/${json.bans[0].id}`, {
      method: "DELETE",
      token: admin.token,
    });
    assert.strictEqual(lifted.status, 200);
    const { json: after } = await apiFetch(baseUrl, "/admin/ip-bans", { token: admin.token });
    assert.deepStrictEqual(after.bans, []);
  });

  it("is limited to instance admins", async () => {
    for (const user of [moderator, member]) {
      for (const [method, path, body] of [
        ["GET", "/admin/ip-bans", undefined],
        ["POST", "/admin/ip-bans", { address: "203.0.113.7" }],
        ["GET", `/admin/users/${member.guid}/ips`, undefined],
      ] as const) {
        const { res } = await apiFetch(baseUrl, path, { method, token: user.token, body });
        assert.strictEqual(res.status, 403, `${method} ${path} as ${user.username}`);
      }
    }
    assert.deepStrictEqual(await IpBanService.list(), []);
  });

  it("rejects malformed user and ban identifiers without changing bans", async () => {
    // anything but a user's GUID names nobody, a local id included
    for (const userGuid of [member.id, String(member.id), `${member.guid}junk`, true, [member.guid], 1.5]) {
      const { res } = await apiFetch(baseUrl, "/admin/ip-bans", {
        method: "POST",
        token: admin.token,
        body: { userGuid },
      });
      assert.strictEqual(res.status, 404, JSON.stringify(userGuid));
    }
    const ban = await IpBanService.create({ address: "203.0.113.7", createdBy: admin.id, requesterIp: undefined });
    const { res } = await apiFetch(baseUrl, `/admin/ip-bans/${ban.id}junk`, { method: "DELETE", token: admin.token });
    assert.strictEqual(res.status, 400);
    assert.strictEqual((await IpBanService.list()).length, 1);
  });

  it("refuses bad addresses, overly broad ranges and loopback", async () => {
    const own = await ownAddress();
    for (const address of ["not an ip", "10.0.0.0/7", own, "127.0.0.1", "::1", "::/16"]) {
      const { res, json } = await apiFetch(baseUrl, "/admin/ip-bans", {
        method: "POST",
        token: admin.token,
        body: { address },
      });
      assert.strictEqual(res.status, 400, address);
      assert.strictEqual(json.error.code, "invalid_parameters");
    }
    assert.deepStrictEqual(await IpBanService.list(), []);
  });

  it("refuses a ban covering the address the admin is connected from", async () => {
    await assert.rejects(
      IpBanService.create({ address: "198.51.100.0/24", createdBy: admin.id, requesterIp: "198.51.100.9" }),
      /That would ban the address you are connected from/,
    );
  });

  it("bans a user's recorded addresses, skipping the admin's own and refusing admins", async () => {
    const { json: none } = await apiFetch(baseUrl, "/admin/ip-bans", {
      method: "POST",
      token: admin.token,
      body: { userGuid: member.guid },
    });
    assert.match(none.error.message, /No addresses have been recorded/);

    await apiFetch(baseUrl, "/user", { token: member.token });
    await database.UserIpAddress.create({ userId: member.id, address: "198.51.100.20" });
    const own = await ownAddress();

    // in tests the member also shares the admin's loopback address, which is left alone
    const { res, json } = await apiFetch(baseUrl, "/admin/ip-bans", {
      method: "POST",
      token: admin.token,
      body: { userGuid: member.guid, reason: "ban evasion" },
    });
    assert.strictEqual(res.status, 200, JSON.stringify(json));
    assert.deepStrictEqual(
      json.bans.map((ban: any) => [ban.address, ban.reason, ban.username]),
      [["198.51.100.20", "ban evasion", member.username]],
    );
    assert.strictEqual(json.skipped.length, 1);
    assert.strictEqual(json.skipped[0].address, own);
    assert.match(json.skipped[0].reason, LOOPBACK_REFUSAL);

    const { json: listed } = await apiFetch(baseUrl, `/admin/users/${member.guid}/ips`, { token: admin.token });
    assert.deepStrictEqual(
      listed.addresses.map((entry: any) => [entry.address, entry.banned]).sort(),
      [
        ["198.51.100.20", true],
        [own, false],
      ].sort(),
    );

    const otherAdmin = await createTestUser("ipban-admin2@test.com");
    await UserService.setInstanceRole(otherAdmin.id, "ADMIN");
    const { res: refused } = await apiFetch(baseUrl, "/admin/ip-bans", {
      method: "POST",
      token: admin.token,
      body: { userGuid: otherAdmin.guid },
    });
    assert.strictEqual(refused.status, 403);
  });

  it("blocks every API request and socket connection from a banned address", async () => {
    const own = await ownAddress();
    assert.strictEqual(await connect(member.token), "connected");

    // inserted directly: tests connect over loopback, which the service refuses to ban
    const ban = await database.IpBan.create({ address: own, createdBy: admin.id });
    IpBanService.invalidate();
    try {
      for (const [path, token] of [
        ["/instance", undefined],
        ["/user", member.token],
        ["/admin/ip-bans", admin.token],
      ] as const) {
        const { res, json } = await apiFetch(baseUrl, path, { token });
        assert.strictEqual(res.status, 403, path);
        assert.strictEqual(json.error.code, "ip_banned", path);
      }

      const { res: login } = await apiFetch(baseUrl, "/auth/email/login", {
        method: "POST",
        body: { email: "ipban-member@test.com", password: "password" },
      });
      assert.strictEqual(login.status, 403, "signing in is refused too");

      assert.strictEqual(await connect(member.token), "ip_banned");
    } finally {
      await IpBanService.remove(ban.id);
    }

    const { res } = await apiFetch(baseUrl, "/user", { token: member.token });
    assert.strictEqual(res.status, 200, "lifting the ban restores access");
  });
});
