import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { api } from "@refract-chat/sdk";

const area = () => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
};
const localStorage = area();
const sessionStorage = area();
Object.assign(globalThis, { window: { localStorage, sessionStorage } });

const { authSession } = await import("../../src/lib/authSession.ts");

const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
const access = (userId: number) => jwt({ userId, exp: Math.floor(Date.now() / 1000) + 3600 });
// a sign-in is its guid; a renewal replaces its refresh token with one issued later
const refresh = (userId: number, tag = "r", issued = 0) =>
  jwt({ userId, guid: `login:${userId}:${tag}`, time: issued });

let refreshes = 0;
let presented: string[] = [];
let answer: () => Promise<{ token: string; refreshToken?: string }>;
Object.assign(api.auth, {
  refreshSession: async (refreshToken: string) => {
    refreshes += 1;
    presented.push(refreshToken);
    return answer();
  },
});
const rejected = () => Promise.reject({ code: "invalid_refresh_token", message: "" });
const unreachable = () => Promise.reject({ code: "network_error", message: "" });

beforeEach(() => {
  authSession.clear();
  localStorage.removeItem("remember_me");
  localStorage.removeItem("auth_token");
  localStorage.removeItem("refresh_token");
  refreshes = 0;
  presented = [];
});

test("renewal is one exchange however many callers ask", async () => {
  authSession.adopt(access(1), refresh(1));
  answer = async () => ({ token: "next" });
  const results = await Promise.all([authSession.renew(), authSession.renew()]);
  assert.equal(refreshes, 1);
  assert.deepEqual(results[0], { status: "renewed", token: "next" });
  assert.equal(localStorage.getItem("auth_token"), "next");
});

test("a new sign-in can renew while the replaced sign-in's request is still pending", async () => {
  authSession.adopt(access(1), refresh(1));
  let finish!: (value: { token: string }) => void;
  answer = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const old = authSession.renew();
  authSession.adopt(access(2), refresh(2));
  answer = async () => ({ token: "new-session" });
  assert.deepEqual(await authSession.renew(), { status: "renewed", token: "new-session" });
  finish({ token: "obsolete-session" });
  assert.deepEqual(await old, { status: "unavailable" });
  assert.equal(localStorage.getItem("auth_token"), "new-session");
  assert.equal(refreshes, 2);
});

test("being unable to reach the instance keeps the sign-in and backs off", async () => {
  const token = access(1);
  authSession.adopt(token, refresh(1));
  answer = unreachable;
  assert.deepEqual(await authSession.renew(), { status: "unavailable" });
  assert.equal(localStorage.getItem("auth_token"), token);
  assert.equal(authSession.dueForRenewal(), true);
  assert.deepEqual(await authSession.renew(), { status: "unavailable" });
  assert.equal(refreshes, 1, "waits out the backoff");
  authSession.resetBackoff();
  await authSession.renew();
  assert.equal(refreshes, 2);
});

test("only the instance refusing the sign-in ends it", async () => {
  authSession.adopt(access(1), refresh(1));
  answer = rejected;
  assert.deepEqual(await authSession.renew(), { status: "ended" });
});

test("a saved session paired with another account's refresh token cannot renew", async () => {
  localStorage.setItem("auth_token", access(1));
  localStorage.setItem("refresh_token", refresh(2));
  authSession.restore();
  answer = async () => ({ token: "next" });
  assert.deepEqual(await authSession.renew(), { status: "ended" });
  assert.equal(refreshes, 0);
});

test("a renewal keeps the refresh token that replaces the one it sent", async () => {
  authSession.adopt(access(1), refresh(1));
  answer = async () => ({ token: "next", refreshToken: refresh(1, "r", 1) });
  await authSession.renew();
  assert.equal(authSession.refreshToken(), refresh(1, "r", 1));
  assert.equal(localStorage.getItem("refresh_token"), refresh(1, "r", 1));
});

test("a tab renews with the refresh token another tab's renewal stored for the same sign-in", async () => {
  authSession.adopt(access(1), refresh(1));
  localStorage.setItem("refresh_token", refresh(1, "r", 1));
  answer = async () => ({ token: "next", refreshToken: refresh(1, "r", 2) });
  await authSession.renew();
  assert.deepEqual(presented, [refresh(1, "r", 1)]);
  assert.equal(localStorage.getItem("refresh_token"), refresh(1, "r", 2));
});

test("a tab keeps its own sign-in when another tab replaces what is stored", async () => {
  const mine = refresh(1);
  const theirs = refresh(2);
  authSession.adopt(access(1), mine);
  localStorage.setItem("refresh_token", theirs);
  assert.equal(authSession.refreshToken(), mine);
  answer = async () => ({ token: "next" });
  await authSession.renew();
  assert.deepEqual(presented, [mine]);
  authSession.clear();
  assert.equal(localStorage.getItem("refresh_token"), theirs);
});

test("a session-only sign-in leaves what another tab remembered", () => {
  const remembered = refresh(1, "remembered");
  localStorage.setItem("refresh_token", remembered);
  localStorage.setItem("remember_me", "false");
  authSession.adopt(access(2), refresh(2, "tab"));
  assert.equal(localStorage.getItem("refresh_token"), remembered);
  assert.equal(authSession.restore() !== null, true);
  assert.equal(authSession.refreshToken(), refresh(2, "tab"));
  authSession.clear();
  assert.equal(localStorage.getItem("refresh_token"), remembered);
});
