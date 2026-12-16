import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import type http from "node:http";
import type { IFederatedUserProfile } from "@refract-chat/sdk";

import database from "../../models";
import FederationShadows, { describeUser, describeUsers } from "../../src/federation/shadows";
import ProfileService from "../../src/services/profile";
import ServerService from "../../src/services/server";
import FederationAudience from "../../src/federation/audience";
import FederationClient from "../../src/federation/client";
import { addTestMember, apiFetch, createTestServer, createTestUser, setTestConfig } from "../helpers";
import { captureFederation, enableFederation, FakeInstance, resetFederationStubs } from "./fixtures";

const profile: IFederatedUserProfile = {
  pronouns: "they/them",
  bio: "A profile from another instance",
  primaryColor: "#5865f2",
  accentColor: null,
  customCss: ".profile-bio { color: red; }",
};

describe("federation: public profiles", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let origin: string;
  let remote: FakeInstance;
  let viewer: Awaited<ReturnType<typeof createTestUser>>;

  before(async () => {
    ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer());
  });
  after(() => httpServer.close());
  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    viewer = await createTestUser(`federated-profile-${Date.now()}@test.com`);
    // a request from elsewhere reaches only someone it can find; remote people share no server
    await database.User.update({ searchVisibility: "everyone" }, { where: { id: viewer.id } });
  });
  afterEach(resetFederationStubs);

  it("delivers CSS-only edits and removals with advancing federation versions", async () => {
    const bob = remote.user("bob");
    const viewerRow = await database.User.findByPk(viewer.id);
    const { delivered } = captureFederation();
    await remote.deliver(
      origin,
      remote.activity(
        "friend.requested",
        {
          from: bob,
          toGuid: viewerRow.guid,
          friendshipGuid: remote.guid("friendship"),
        },
        bob.guid,
      ),
    );
    let version = new Date(viewerRow.updatedAt).getTime();
    for (const customCss of [profile.customCss, null]) {
      const result = await apiFetch(baseUrl, "/user", { method: "PATCH", token: viewer.token, body: { customCss } });
      assert.equal(result.res.status, 200, JSON.stringify(result.json));
      const update = delivered.filter((entry) => entry.activity.type === "user.updated").at(-1)!.activity as any;
      assert.ok(Date.parse(update.payload.user.updatedAt) > version);
      version = Date.parse(update.payload.user.updatedAt);
      assert.equal(update.payload.user.profile?.customCss ?? null, customCss);
      assert.equal(update.payload.user.searchVisibility, undefined);
    }
    await ProfileService.apply(viewer.id, { user: {}, profile: { customCss: profile.customCss } });
    const user = await database.User.findByPk(viewer.id);
    assert.equal((await describeUser(user, { includeProfile: true })).profile?.customCss, profile.customCss);
    assert.equal((await describeUser(user)).profile, undefined);
    assert.equal((await describeUsers([user]))[0].profile, undefined);
  });

  it("fetches an existing lightweight shadow's full profile before answering its first open", async () => {
    const bob = remote.user("bob");
    const copyId = (await FederationShadows.upsertUser(remote.row, bob))!;
    const { requests } = captureFederation((domain, method, path) => {
      assert.equal(domain, remote.domain);
      assert.equal(method, "GET");
      assert.equal(path, `/users/${encodeURIComponent(bob.guid)}`);
      return { user: { ...bob, profile } };
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await apiFetch(baseUrl, `/user/${bob.guid}/profile`, { token: viewer.token });
      assert.equal(result.res.status, 200, JSON.stringify(result.json));
      assert.equal(result.json.profile.customCss, profile.customCss);
      assert.equal(result.json.profile.bio, profile.bio);
      assert.equal(result.json.profile.user.id, copyId);
    }
    assert.equal(requests.length, 1);
  });

  it("applies signed updates and clears, ignoring older or third-party profile changes", async () => {
    const bob = remote.user("bob");
    const copyId = (await FederationShadows.upsertUser(remote.row, bob))!;
    const updated = { ...bob, profile, updatedAt: new Date(Date.now() + 1000).toISOString() };
    const result = await remote.deliver(origin, remote.activity("user.updated", { user: updated }, bob.guid));
    assert.equal(result.res.status, 202, JSON.stringify(result.json));
    assert.equal((await database.UserProfile.findByPk(copyId)).customCss, profile.customCss);
    await FederationShadows.upsertUser(remote.row, { ...bob, profile: { ...profile, customCss: null } });
    const other = await new FakeInstance("other.example").register();
    await FederationShadows.upsertUser(other.row, { ...updated, profile: null });
    assert.equal((await database.UserProfile.findByPk(copyId)).customCss, profile.customCss);
    await remote.deliver(
      origin,
      remote.activity(
        "user.updated",
        {
          user: { ...updated, profile: null, updatedAt: new Date(Date.now() + 2000).toISOString() },
        },
        bob.guid,
      ),
    );
    assert.equal(await database.UserProfile.findByPk(copyId), null);
  });

  it("retains legacy omissions and enforces this instance's CSS display policy", async () => {
    const bob = { ...remote.user("bob"), profile };
    const copyId = (await FederationShadows.upsertUser(remote.row, bob))!;
    await FederationShadows.upsertUser(remote.row, {
      ...bob,
      profile: undefined,
      updatedAt: new Date(Date.now() + 1000).toISOString(),
    });
    assert.equal((await ProfileService.getProfile(viewer.id, copyId))?.customCss, profile.customCss);
    await setTestConfig({ "profiles.customCssEnabled": false });
    assert.equal((await ProfileService.getProfile(viewer.id, copyId))?.customCss, null);
    assert.equal((await database.UserProfile.findByPk(copyId)).customCss, profile.customCss);
    await setTestConfig({ "profiles.customCssEnabled": true });
    assert.equal((await ProfileService.getProfile(viewer.id, copyId))?.customCss, profile.customCss);
  });

  describe("one of ours, looked up by GUID", () => {
    let viewerGuid: string;
    const lookup = () => remote.send(origin, "GET", `/users/${encodeURIComponent(viewerGuid)}`);

    beforeEach(async () => {
      // found only by people who share a server with them
      await database.User.update({ searchVisibility: "mutual_servers" }, { where: { id: viewer.id } });
      viewerGuid = (await database.User.findByPk(viewer.id)).guid;
      FederationAudience.forgetLive();
    });

    it("is described only to an instance that already holds a copy of them: a GUID alone isn't proof", async () => {
      assert.equal((await lookup()).res.status, 404);

      const { server } = await ServerService.create({ name: "shared", createdBy: viewer.id });
      const bobId = (await FederationShadows.upsertUser(remote.row, remote.user("bob")))!;
      await addTestMember(server.id, bobId);
      FederationAudience.forgetLive();
      const found = await lookup();
      assert.equal(found.res.status, 200);
      assert.equal(found.json.user.guid, viewerGuid);
    });

    it("is described to an instance we just sent a request signed as them, so it can tell who asks", async () => {
      captureFederation(() => ({ success: true }));
      await FederationClient.request(remote.domain, "GET", "/ping", { actor: viewerGuid });
      assert.equal((await lookup()).res.status, 200);
    });

    it("is described to anyone whose search setting lets them be found", async () => {
      await database.User.update({ searchVisibility: "everyone" }, { where: { id: viewer.id } });
      assert.equal((await lookup()).res.status, 200);
    });
  });
});
