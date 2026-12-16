import { describe, it, before, beforeEach, afterEach, after } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { statSync } from "node:fs";

import { FEDERATION_PROTOCOL_VERSION, FEDERATION_WELL_KNOWN_PATH } from "@refract-chat/sdk";

import { createTestServer, createTestUser } from "../helpers";
import database from "../../models";
import ConfigLibrary from "../../src/lib/config";
import FederationKeys from "../../src/federation/keys";
import FederationPolicy from "../../src/federation/policy";
import { validateWellKnown } from "../../src/federation/registry";
import { FakeInstance, LOCAL, enableFederation, resetFederationStubs } from "./fixtures";

let httpServer: http.Server;
let origin: string;
let remote: FakeInstance;

describe("federation transport", () => {
  before(async () => {
    ({ httpServer, socketUrl: origin } = await createTestServer());
  });

  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
  });

  afterEach(resetFederationStubs);

  after(() => {
    httpServer.close();
  });

  describe("policy", () => {
    it("is open apart from the block list when no allow list is set", () => {
      assert.equal(FederationPolicy.isAllowed("remote.example"), true);
      ConfigLibrary.setFederationConfigForTests({ blockedInstances: ["remote.example"] });
      assert.equal(FederationPolicy.isAllowed("remote.example"), false);
      assert.equal(FederationPolicy.isAllowed("other.example"), true);
    });

    it("only lets in listed instances once an allow list is set, and the block list still wins", () => {
      ConfigLibrary.setFederationConfigForTests({ allowedInstances: ["remote.example", "other.example"] });
      assert.equal(FederationPolicy.isAllowed("remote.example"), true);
      assert.equal(FederationPolicy.isAllowed("third.example"), false);
      ConfigLibrary.setFederationConfigForTests({ blockedInstances: ["other.example"] });
      assert.equal(FederationPolicy.isAllowed("other.example"), false);
    });

    it("never federates with itself, private hosts, or anything while switched off", () => {
      assert.equal(FederationPolicy.isAllowed(LOCAL), false);
      for (const host of ["localhost:8878", "10.0.0.5", "redis", "printer.local", "Remote.Example"]) {
        assert.equal(FederationPolicy.isAllowed(host), false, host);
      }
      ConfigLibrary.setFederationConfigForTests({ development: true });
      assert.equal(FederationPolicy.isAllowed("localhost:8878"), true);
      ConfigLibrary.setFederationConfigForTests({ enabled: false });
      assert.equal(FederationPolicy.isAllowed("remote.example"), false);
    });
  });

  describe("keys and the well-known file", () => {
    it("creates the signing key on first use, readable only by its owner, and keeps it", () => {
      const first = FederationKeys.publicKey();
      const path = ConfigLibrary.getFederationConfig().privateKeyPath;
      // Windows reports synthetic mode bits; Linux CI enforces the POSIX mode.
      if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
      FederationKeys.resetForTests();
      assert.equal(FederationKeys.publicKey(), first);
    });

    it("publishes who this instance is and the key it signs with", async () => {
      const res = await fetch(`${origin}${FEDERATION_WELL_KNOWN_PATH}`);
      assert.equal(res.status, 200);
      const body: any = await res.json();
      assert.equal(body.base_url, LOCAL);
      assert.equal(body.federation_url, `https://${LOCAL}/federation/v1`);
      assert.equal(body.public_key, FederationKeys.publicKey());
      // and it is what another instance would accept
      assert.deepEqual(validateWellKnown(LOCAL, body).public_key, body.public_key);
    });

    it("hides the well-known file while federation is off", async () => {
      ConfigLibrary.setFederationConfigForTests({ enabled: false });
      const res = await fetch(`${origin}${FEDERATION_WELL_KNOWN_PATH}`);
      assert.equal(res.status, 404);
    });

    it("refuses a well-known file that points somewhere else", () => {
      const good = {
        version: FEDERATION_PROTOCOL_VERSION,
        base_url: "remote.example",
        federation_url: "https://remote.example/federation/v1",
        livekit_url: null,
        public_key: remote.publicKeyB64,
      };
      assert.equal(validateWellKnown("remote.example", good).federation_url, good.federation_url);
      assert.throws(() => validateWellKnown("remote.example", { ...good, base_url: "evil.example" }));
      assert.throws(() => validateWellKnown("remote.example", { ...good, federation_url: "https://10.0.0.1/x" }));
      assert.throws(() => validateWellKnown("remote.example", { ...good, federation_url: "http://remote.example/x" }));
      assert.throws(() => validateWellKnown("remote.example", { ...good, public_key: "bm90IGEga2V5" }));
    });

    it("refuses an instance on another major version of the protocol", () => {
      const file = {
        version: FEDERATION_PROTOCOL_VERSION,
        base_url: "remote.example",
        federation_url: "https://remote.example/federation/v1",
        livekit_url: null,
        public_key: remote.publicKeyB64,
      };
      const [major, minor] = FEDERATION_PROTOCOL_VERSION.split(".").map(Number);
      assert.equal(
        validateWellKnown("remote.example", { ...file, version: `${major}.${minor + 1}.0` }).version,
        `${major}.${minor + 1}.0`,
      );
      for (const version of [`${major + 1}.0.0`, `${major - 1}.9.9`, "", undefined, 2]) {
        assert.throws(() => validateWellKnown("remote.example", { ...file, version }), /protocol/);
      }
    });
  });

  describe("signed requests", () => {
    let alice: { id: number; username: string };

    beforeEach(async () => {
      alice = await createTestUser(`fed-alice-${Date.now()}@test.com`);
      await database.User.update({ searchVisibility: "everyone" }, { where: { id: alice.id } });
    });

    it("answers a properly signed lookup of a local user, by name or by GUID", async () => {
      const byName = await remote.send(origin, "GET", `/users/${alice.username.toUpperCase()}`);
      assert.equal(byName.res.status, 200);
      assert.equal(byName.json.user.username, alice.username);
      assert.match(byName.json.user.guid, new RegExp(`^user:${LOCAL.replace(/\./g, "\\.")}:`));

      const byGuid = await remote.send(origin, "GET", `/users/${encodeURIComponent(byName.json.user.guid)}`);
      assert.equal(byGuid.json.user.username, alice.username);

      const missing = await remote.send(origin, "GET", "/users/nobody-here");
      assert.equal(missing.res.status, 404);
    });

    it("refuses forged, stale, misdirected and replayed requests", async () => {
      const path = `/users/${alice.username}`;
      const cases: [string, Parameters<FakeInstance["send"]>[4]][] = [
        ["meant for another instance", { target: "other.example" }],
        ["too old", { date: new Date(Date.now() - 10 * 60 * 1000).toISOString() }],
        ["body does not match", { digest: "sha-256=AAAA" }],
        ["actor from another instance", { actor: `user:other.example:d479de4c-ad01-413e-bf47-5d85cfdb0ceb` }],
      ];
      for (const [label, overrides] of cases) {
        const { res } = await remote.send(origin, "GET", path, undefined, overrides);
        assert.equal(res.status, 401, label);
      }

      // signed by someone else's key
      const impostor = new FakeInstance("remote.example");
      assert.equal((await impostor.send(origin, "GET", path)).res.status, 401);

      // the same signed request, twice
      const fullPath = `/federation/v1${path}`;
      const headers = remote.headers("GET", fullPath, "");
      assert.equal((await fetch(`${origin}${fullPath}`, { headers })).status, 200);
      assert.equal((await fetch(`${origin}${fullPath}`, { headers })).status, 401);
    });

    it("refuses instances policy keeps out, and everything while federation is off", async () => {
      ConfigLibrary.setFederationConfigForTests({ blockedInstances: ["remote.example"] });
      assert.equal((await remote.send(origin, "GET", `/users/${alice.username}`)).res.status, 403);

      ConfigLibrary.setFederationConfigForTests({ blockedInstances: [], allowedInstances: ["other.example"] });
      assert.equal((await remote.send(origin, "GET", `/users/${alice.username}`)).res.status, 403);

      ConfigLibrary.setFederationConfigForTests({ enabled: false });
      assert.equal((await remote.send(origin, "GET", `/users/${alice.username}`)).res.status, 404);
    });
  });

  describe("inbox", () => {
    it("takes each activity once, and refuses ones claiming another origin", async () => {
      const alice = await createTestUser(`fed-inbox-${Date.now()}@test.com`);
      await database.User.update({ searchVisibility: "everyone" }, { where: { id: alice.id } });
      const aliceGuid = (await remote.send(origin, "GET", `/users/${alice.username}`)).json.user.guid;
      const bob = remote.user("bob");
      const request = remote.activity(
        "friend.requested",
        { from: bob, toGuid: aliceGuid, friendshipGuid: remote.guid("friendship") },
        bob.guid,
      );

      const first = await remote.deliver(origin, request);
      assert.equal(first.res.status, 202);
      assert.deepEqual([first.json.accepted, first.json.rejected], [1, 0]);

      const again = await remote.deliver(origin, request);
      assert.deepEqual([again.json.accepted, again.json.rejected], [0, 0]);

      const forged = {
        ...remote.activity(
          "friend.requested",
          { from: bob, toGuid: aliceGuid, friendshipGuid: remote.guid("friendship") },
          bob.guid,
        ),
        origin: "other.example",
      };
      const refused = await remote.deliver(origin, forged as any);
      assert.deepEqual([refused.json.accepted, refused.json.rejected], [0, 1]);
    });
  });
});
