import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import http from "node:http";
import { getServerWelcomeChannelId } from "@refract-chat/sdk";

import database from "../../models";
import FederationMessages from "../../src/federation/messages";
import FederationServers from "../../src/federation/servers";
import { checkActivity, SchemaError } from "../../src/federation/schema";
import ServerWelcomeService from "../../src/services/serverWelcome";
import PushService from "../../src/services/push";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import {
  FakeInstance,
  LOCAL,
  captureFederation,
  enableFederation,
  remoteServerSnapshot,
  resetFederationStubs,
  wireMessage,
} from "./fixtures";

describe("federation: server welcome events", () => {
  let httpServer: http.Server;
  let baseUrl: string;
  let origin: string;
  let remote: FakeInstance;
  let alice: Awaited<ReturnType<typeof createTestUser>>;
  let aliceGuid: string;
  before(async () => ({ httpServer, baseUrl, socketUrl: origin } = await createTestServer()));
  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("remote.example").register();
    alice = await createTestUser("welcome-federation@test.com");
    aliceGuid = (await database.User.findByPk(alice.id)).guid;
  });
  afterEach(resetFederationStubs);
  after(() => httpServer.close());

  it("welcomes a remote invite-link join on the owning instance and sends a portable channel setting", async () => {
    const ownerServer = await apiFetch(baseUrl, "/server", {
      method: "POST",
      token: alice.token,
      body: { name: "Home" },
    });
    const serverId = ownerServer.json.server.id;
    const channel = ownerServer.json.channels.text;
    await apiFetch(baseUrl, `/server/${serverId}`, {
      method: "PATCH",
      token: alice.token,
      body: { welcomeChannelId: channel.id },
    });
    const link = await apiFetch(baseUrl, `/server/${serverId}/invite-links`, {
      method: "POST",
      token: alice.token,
      body: {},
    });
    const bob = remote.user("newcomer");
    const { delivered } = captureFederation(() => ({ success: true, user: bob }));
    const joined = await remote.send(origin, "POST", `/invites/${link.json.link.code}/join`, undefined, {
      actor: bob.guid,
    });
    assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
    assert.equal(joined.json.snapshot.server.welcomeChannelGuid, channel.guid);
    const [message] = joined.json.messages;
    assert.equal(message.systemType, "member_joined");
    assert.equal(message.authorGuid, null);
    assert.match(message.content, /<@guid:user:remote\.example:/);
    const sent = delivered.find((entry) => entry.activity.type === "message.created");
    assert.ok(sent);
    assert.equal((sent.activity.payload as any).author, null);
    const again = await remote.send(origin, "POST", `/invites/${link.json.link.code}/join`, undefined, {
      actor: bob.guid,
    });
    assert.equal(again.res.status, 200, JSON.stringify(again.json));
    assert.equal(await database.Message.count({ where: { channelId: channel.id, systemType: "member_joined" } }), 1);
  });

  it("maps the welcome GUID to a replica's channel ID and keeps snapshot replay silent", async () => {
    captureFederation();
    const snapshot = remoteServerSnapshot(remote.user("owner"), { guid: aliceGuid, username: alice.username });
    snapshot.server.welcomeChannelGuid = snapshot.channels[0].guid;
    const id = await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
    assert.ok(id);
    const channel = await database.Channel.findOne({ where: { guid: snapshot.channels[0].guid } });
    assert.equal(getServerWelcomeChannelId((await database.Server.findByPk(id)).config), channel.id);
    await ServerWelcomeService.memberJoined(id, alice.id);
    await FederationServers.applySnapshot(
      remote.row,
      { ...snapshot, version: snapshot.version + 1 },
      { admit: alice.id },
    );
    assert.equal(await database.Message.count(), 0);
    const changed = {
      ...snapshot,
      version: snapshot.version + 2,
      server: { ...snapshot.server, welcomeChannelGuid: snapshot.channels[1].guid },
    };
    await FederationServers.applySnapshot(remote.row, changed, { admit: alice.id });
    assert.equal(getServerWelcomeChannelId((await database.Server.findByPk(id)).config), null);
  });

  it("accepts authorless welcome events only from their owning server channel, and applies them idempotently", async () => {
    captureFederation();
    const snapshot = remoteServerSnapshot(remote.user("owner"), { guid: aliceGuid, username: alice.username });
    await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
    const wire = {
      ...wireMessage(snapshot.channels[0].guid, aliceGuid, `Welcome <@guid:${aliceGuid}> to the server!`),
      authorGuid: null,
      systemType: "member_joined" as const,
    };
    const activity = remote.activity("message.created", { message: wire, author: null });
    const valid = checkActivity(remote.domain, LOCAL, activity);
    const applied = await FederationMessages.apply(remote.row, (valid.payload as any).message, null, { live: true });
    assert.equal(applied?.created, true);
    assert.equal((await database.Message.findByPk(applied!.id)).createdBy, null);
    assert.equal((await FederationMessages.apply(remote.row, wire, null, { live: true }))?.created, false);
    assert.equal(await database.Message.count(), 1);
    await assert.rejects(
      () =>
        FederationMessages.apply(
          remote.row,
          { ...wire, guid: remote.guid("message"), channelGuid: snapshot.channels[1].guid },
          null,
          { live: true },
        ),
      /server events/,
    );
  });

  it("accepts authorless calendar reminders through the same channel-owner checks", async () => {
    captureFederation();
    const snapshot = remoteServerSnapshot(remote.user("owner"), { guid: aliceGuid, username: alice.username });
    await FederationServers.applySnapshot(remote.row, snapshot, { admit: alice.id });
    const wire = {
      ...wireMessage(snapshot.channels[0].guid, aliceGuid, `Event reminder: Session starts soon. <@guid:${aliceGuid}>`),
      authorGuid: null,
      systemType: "calendar_event_reminder" as const,
    };
    const valid = checkActivity(
      remote.domain,
      LOCAL,
      remote.activity("message.created", { message: wire, author: null }),
    );
    const applied = await FederationMessages.apply(remote.row, (valid.payload as any).message, null, { live: true });
    assert.ok(applied?.created);
    const saved = await database.Message.findByPk(applied!.id);
    assert.equal(saved.systemType, "calendar_event_reminder");
    assert.deepEqual(saved.mentionUserIds, []);
    assert.deepEqual(saved.mentionDirectUserIds, []);
    assert.ok(saved.content.includes(`<@user:${alice.id}>`));
    assert.equal((await FederationMessages.describe(applied!.id))?.author, null);
    const queue = PushService.queueMessage;
    const pushed: number[] = [];
    PushService.queueMessage = (id) => {
      pushed.push(id);
    };
    try {
      await FederationMessages.announce(applied);
      assert.deepEqual(pushed, []);
    } finally {
      PushService.queueMessage = queue;
    }
    await assert.rejects(
      () => FederationMessages.apply(remote.row, { ...wire, channelGuid: snapshot.channels[1].guid }, null),
      /server events/,
    );
    assert.throws(
      () =>
        checkActivity(
          remote.domain,
          LOCAL,
          remote.activity("message.created", {
            message: { ...wire, authorGuid: aliceGuid },
            author: null,
          }),
        ),
      SchemaError,
    );
  });

  it("refuses forged event authors, unknown types, user-minted events and authorless ordinary messages", () => {
    const base = {
      ...wireMessage(remote.guid("channel"), aliceGuid, "Welcome!"),
      authorGuid: null,
      systemType: "member_joined" as const,
    };
    for (const changes of [
      { authorGuid: aliceGuid },
      { systemType: "admin_notice" },
      { guid: `message:${LOCAL}:00000000-0000-4000-8000-000000000000` },
      { systemType: null },
    ]) {
      assert.throws(
        () =>
          checkActivity(
            remote.domain,
            LOCAL,
            remote.activity("message.created", { message: { ...base, ...changes } as any, author: null }),
          ),
        SchemaError,
      );
    }
  });
});
