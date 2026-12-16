import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_INSTANCE_QUERY,
  isInstanceFiltered,
  needsDecision,
  queryInstances,
  type InstanceQuery,
} from "../../src/lib/federationInstances.ts";
import { policyAllowsVoiceServer, reloadForVoiceServer, sameVoiceServer } from "../../src/lib/voiceServerPolicy.ts";

const instance = (domain: string, extra: Record<string, unknown> = {}) => ({
  domain,
  trust: "approved" as "approved" | "pending" | "rejected",
  policy: "allowed" as "allowed" | "blocked" | "not_allowed",
  status: "available" as "available" | "unavailable",
  pendingKey: null as { fingerprint: string; seenAt: number | null } | null,
  lastSeenAt: null as number | null,
  copies: { users: 0, servers: 0, conversations: 0 },
  ...extra,
});

const instances = [
  instance("remote.example", { copies: { users: 4, servers: 1, conversations: 0 }, lastSeenAt: 2000 }),
  instance("new.example", { trust: "pending" }),
  instance("rotated.example", { pendingKey: { fingerprint: "abcd", seenAt: 1 }, lastSeenAt: 3000 }),
  instance("bad.example", { trust: "rejected", policy: "blocked" }),
  instance("down.example", { status: "unavailable", copies: { users: 1, servers: 6, conversations: 0 } }),
];

const domains = (query: Partial<InstanceQuery>) =>
  queryInstances(instances, { ...DEFAULT_INSTANCE_QUERY, ...query }).map((entry) => entry.domain);

describe("federated instance list", () => {
  it("lists domains A to Z by default", () => {
    assert.deepEqual(domains({}), ["bad.example", "down.example", "new.example", "remote.example", "rotated.example"]);
    assert.equal(isInstanceFiltered(DEFAULT_INSTANCE_QUERY), false);
  });

  it("finds those waiting on an admin: to be let in, or with a new key", () => {
    assert.deepEqual(domains({ state: "decision" }), ["new.example", "rotated.example"]);
    assert.equal(needsDecision(instances[0]), false);
    assert.equal(needsDecision(instances[1]), true);
    assert.equal(needsDecision(instances[2]), true);
  });

  it("filters by trust, by reachability and by the config's lists", () => {
    assert.deepEqual(domains({ state: "rejected" }), ["bad.example"]);
    assert.deepEqual(domains({ state: "unavailable" }), ["down.example"]);
    assert.deepEqual(domains({ state: "refused" }), ["bad.example"]);
    assert.equal(domains({ state: "approved" }).length, 3);
  });

  it("searches the domain, ignoring case", () => {
    assert.deepEqual(domains({ search: "  ROT " }), ["rotated.example"]);
    assert.equal(isInstanceFiltered({ ...DEFAULT_INSTANCE_QUERY, search: "x" }), true);
  });

  it("sorts counts and dates with the most first, never-seen last", () => {
    assert.deepEqual(domains({ sort: "users" }).slice(0, 2), ["remote.example", "down.example"]);
    assert.deepEqual(domains({ sort: "servers" })[0], "down.example");
    assert.deepEqual(domains({ sort: "lastSeen" }).slice(0, 2), ["rotated.example", "remote.example"]);
  });
});

// A page's policy lists the voice servers known when it loaded; another instance's, met since, is not in it.
describe("another instance's voice server and the page's policy", () => {
  const policy =
    "default-src 'self'; connect-src 'self' blob: https://static.klipy.com wss://livekit.home.example https://livekit.home.example; frame-ancestors 'none';";
  const withRemote = policy.replace(
    "https://livekit.home.example;",
    "https://livekit.home.example wss://voice.remote.example https://voice.remote.example;",
  );

  it("reads whether a policy lets the page reach a voice server", () => {
    assert.equal(policyAllowsVoiceServer(policy, "wss://livekit.home.example"), true);
    assert.equal(policyAllowsVoiceServer(policy, "wss://voice.remote.example"), false);
    assert.equal(policyAllowsVoiceServer(withRemote, "wss://voice.remote.example/"), true);
    // the scheme and the port are part of what is allowed
    assert.equal(policyAllowsVoiceServer(withRemote, "ws://voice.remote.example"), false);
    assert.equal(policyAllowsVoiceServer(withRemote, "wss://voice.remote.example:7443"), false);
    assert.equal(policyAllowsVoiceServer("connect-src 'self' ws://127.0.0.1:7966", "ws://127.0.0.1:7966"), true);
    assert.equal(policyAllowsVoiceServer("connect-src 'self' ws://127.0.0.1:7966", "ws://127.0.0.1:7967"), false);
    // an operator's own policy: a scheme, a wildcard host, or everything
    assert.equal(policyAllowsVoiceServer("connect-src 'self' wss:", "wss://voice.remote.example"), true);
    assert.equal(policyAllowsVoiceServer("connect-src wss://*.remote.example", "wss://voice.remote.example"), true);
    assert.equal(policyAllowsVoiceServer("connect-src wss://*.remote.example", "wss://remote.example"), false);
    assert.equal(policyAllowsVoiceServer("connect-src *", "wss://voice.remote.example"), true);
    // default-src stands in when there is no connect-src; no policy allows everything
    assert.equal(policyAllowsVoiceServer("default-src 'self'", "wss://voice.remote.example"), false);
    assert.equal(policyAllowsVoiceServer("frame-ancestors 'none'", "wss://voice.remote.example"), true);
    assert.equal(policyAllowsVoiceServer(null, "wss://voice.remote.example"), true);
    assert.equal(policyAllowsVoiceServer(policy, "not a url"), false);
  });

  it("recognises the refused connection as the voice server's, however the browser reports it", () => {
    const server = "wss://voice.remote.example";
    assert.equal(sameVoiceServer("wss://voice.remote.example/rtc/v1?access_token=abc", server), true);
    assert.equal(sameVoiceServer("wss://voice.remote.example", server), true);
    // the client then asks the same host over https why it failed
    assert.equal(sameVoiceServer("https://voice.remote.example/rtc/v1/validate?access_token=abc", server), true);
    assert.equal(sameVoiceServer("wss://static.klipy.com/x", server), false);
    assert.equal(sameVoiceServer("ws://127.0.0.1:7966/rtc", "ws://127.0.0.1:7967"), false);
    assert.equal(sameVoiceServer("inline", server), false);
  });

  const deps = (served: string | null | undefined, kept: Record<string, string> = {}, now = 1_000_000) => {
    const calls = { reloads: 0, saved: 0 };
    return {
      calls,
      kept,
      deps: {
        readPolicy: async () => served,
        storage: {
          getItem: (key: string) => kept[key] ?? null,
          setItem: (key: string, value: string) => void (kept[key] = value),
        },
        now: () => now,
        reload: () => void calls.reloads++,
      },
    };
  };

  it("loads the page again, leaving word of the call, when a page loaded now may reach it", async () => {
    const fresh = deps(withRemote);
    const order: string[] = [];
    fresh.deps.reload = () => void order.push("reload");
    assert.equal(
      await reloadForVoiceServer("wss://voice.remote.example", () => void order.push("saved"), fresh.deps),
      true,
    );
    assert.deepEqual(order, ["saved", "reload"]);
  });

  it("does not reload when that would change nothing, or has just been tried", async () => {
    // the policy served now still does not name it (an operator's own, say)
    const same = deps(policy);
    assert.equal(
      await reloadForVoiceServer("wss://voice.remote.example", () => void same.calls.saved++, same.deps),
      false,
    );
    // it could not be read
    const unread = deps(undefined);
    assert.equal(await reloadForVoiceServer("wss://voice.remote.example", () => {}, unread.deps), false);
    assert.deepEqual([same.calls.reloads, same.calls.saved, unread.calls.reloads], [0, 0, 0]);

    // reloaded for it a moment ago and refused again: shown, not looped
    const once = deps(withRemote);
    assert.equal(await reloadForVoiceServer("wss://voice.remote.example", () => {}, once.deps), true);
    const again = deps(withRemote, once.kept, 1_000_000 + 30_000);
    assert.equal(await reloadForVoiceServer("wss://voice.remote.example", () => {}, again.deps), false);
    assert.equal(again.calls.reloads, 0);
    // another voice server, or the same one much later, is its own case
    const other = deps(withRemote.replace(/voice\.remote/g, "voice.other"), once.kept, 1_000_000 + 30_000);
    assert.equal(await reloadForVoiceServer("wss://voice.other.example", () => {}, other.deps), true);
    const later = deps(withRemote, { ...once.kept }, 1_000_000 + 10 * 60_000);
    assert.equal(await reloadForVoiceServer("wss://voice.remote.example", () => {}, later.deps), true);
  });
});
