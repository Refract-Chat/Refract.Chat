import assert from "node:assert/strict";
import type http from "node:http";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import { SocketEventType } from "@refract-chat/sdk";
import database from "../../models";
import ChannelService from "../../src/services/channel";
import LivekitRoomService from "../../src/services/livekitRoom";
import storage from "../../src/redis/redis";
import FederationCall from "../../src/federation/call";
import FederationChannels from "../../src/federation/channels";
import FederationEvents from "../../src/federation/events";
import FederationMaintenance from "../../src/federation/maintenance";
import FederationShadows from "../../src/federation/shadows";
import { apiFetch, createTestServer, createTestUser } from "../helpers";
import { FakeInstance, LOCAL, captureFederation, enableFederation, resetFederationStubs } from "./fixtures";

describe("federation: retaining the active call host", () => {
  const getClient = LivekitRoomService.getClient;
  let httpServer: http.Server;
  let baseUrl: string;
  let remote: FakeInstance;
  let alice: any;
  let bob: any;
  let bobId: number;
  let channel: any;

  before(async () => {
    ({ httpServer, baseUrl } = await createTestServer());
  });
  after(() => httpServer.close());
  afterEach(() => {
    resetFederationStubs();
    LivekitRoomService.getClient = getClient;
  });
  beforeEach(async () => {
    enableFederation();
    remote = await new FakeInstance("owner.example").register();
    const account = await createTestUser(`hosted-copy-${Date.now()}@test.com`);
    alice = { ...(await database.User.findByPk(account.id)).get({ plain: true }), token: account.token };
    bob = remote.user("bob");
    bobId = (await FederationShadows.upsertUser(remote.row, bob))!;
    captureFederation();
    const created = await ChannelService.createPrivateChannel([alice.id, bobId]);
    channel = await database.Channel.findByPk(created.id);
    LivekitRoomService.getClient = () => ({ deleteRoom: async () => undefined }) as any;
  });

  async function hostCopy() {
    const snapshot = (await FederationChannels.buildSnapshot(channel.id))!;
    snapshot.channel.guid = remote.guid("channel");
    await channel.update({ guid: snapshot.channel.guid, instanceId: remote.row.id, remoteVersion: new Date(0) });
    await FederationCall.remember(
      channel,
      {
        callId: "ongoing-hosted-call",
        generation: 1,
        hostDomain: LOCAL,
        encryptionKey: "shared-test-key",
      },
      900,
    );
    await storage.channelLive.addUserToChannel(channel.id, channel.guid, {
      id: bobId,
      guid: bob.guid,
      username: bob.username,
      isMuted: false,
      isDeaf: false,
      streams: [],
    });
    return snapshot;
  }

  it("keeps the current membership and call after its last local member leaves, then releases the copy on finish", async () => {
    const snapshot = await hostCopy();
    snapshot.members = snapshot.members.filter((member) => member.userGuid !== alice.guid);
    assert.equal(await FederationChannels.applySnapshot(remote.row, snapshot), channel.id);
    assert.equal(await database.ChannelMember.count({ where: { channelId: channel.id, userId: alice.id } }), 0);
    assert.equal((await FederationCall.get(channel))?.callId, "ongoing-hosted-call");
    const denied = await apiFetch(baseUrl, `/message/channel/${channel.id}`, { token: alice.token });
    assert.ok([403, 404].includes(denied.res.status), JSON.stringify(denied.json));
    assert.equal((await FederationMaintenance.prune()).channels, 0);

    const newcomer = remote.user("charlie");
    snapshot.version++;
    snapshot.users.push(newcomer);
    snapshot.members.push({ userGuid: newcomer.guid, role: "MEMBER" });
    await FederationChannels.applySnapshot(remote.row, snapshot);
    assert.equal(await database.ChannelMember.count({ where: { channelId: channel.id } }), 2);
    await FederationChannels.releaseHostedCopy(channel.guid);
    assert.ok(await database.Channel.findByPk(channel.id), "an active route still needs its host copy");

    captureFederation((_domain, _method, path) => {
      assert.equal(path, "/voice/live");
      return { success: true };
    });
    await FederationCall.publishLive(channel, true);
    assert.equal(await FederationCall.get(channel), null);
    assert.equal(await database.Channel.findByPk(channel.id), null);
  });

  it("retains the host on direct membership removal but honours explicit conversation deletion", async () => {
    await hostCopy();
    await FederationChannels.removeMembers(remote.row, channel.guid, [alice.guid]);
    assert.ok(await database.Channel.findByPk(channel.id));
    assert.equal(await database.ChannelMember.count({ where: { channelId: channel.id, userId: alice.id } }), 0);
    await FederationChannels.removeMembers(remote.row, channel.guid, null);
    assert.equal(await database.Channel.findByPk(channel.id), null);
  });

  it("does not retain a copy solely for an unused reservation", async () => {
    await hostCopy();
    await storage.channelLive.removeUserFromChannel(channel.id, bobId);
    await FederationChannels.removeMembers(remote.row, channel.guid, [alice.guid]);
    assert.equal(await database.Channel.findByPk(channel.id), null);
  });

  it("keeps an owner-local participant routed to the selected host after the last remote member leaves", async () => {
    await FederationCall.remember(channel, {
      callId: "remote-host-call",
      generation: 1,
      hostDomain: remote.domain,
      encryptionKey: "shared-test-key",
    });
    await database.ChannelMember.destroy({ where: { channelId: channel.id, userId: bobId } });
    assert.equal(await FederationCall.applies(channel), true);
    const { requests } = captureFederation((_domain, _method, path, options) => {
      assert.equal(path, "/voice/token");
      assert.equal(options.body.callId, "remote-host-call");
      return {
        participantToken: "host-token",
        serverUrl: `wss://livekit.${remote.domain}`,
        roomName: channel.guid,
        encryptionKey: "shared-test-key",
      };
    });
    const joined = await apiFetch(baseUrl, `/livekit/token/${channel.id}`, { token: alice.token });
    assert.equal(joined.res.status, 200, JSON.stringify(joined.json));
    assert.equal(joined.json.serverUrl, `wss://livekit.${remote.domain}`);
    assert.equal(requests[0].domain, remote.domain);
  });

  it("continues sending membership snapshots to a remote host with no remaining local members", async () => {
    await FederationCall.remember(channel, {
      callId: "remote-host-call",
      generation: 1,
      hostDomain: remote.domain,
      encryptionKey: "shared-test-key",
    });
    await database.ChannelMember.destroy({ where: { channelId: channel.id, userId: bobId } });
    const { delivered } = captureFederation();
    await FederationEvents.channelEvent(channel, SocketEventType.CHANNEL_MEMBER_LEFT, { userId: bobId });
    const snapshots = delivered.filter((entry) => entry.activity.type === "channel.snapshot");
    assert.equal(snapshots.length, 1);
    assert.equal(snapshots[0].domain, remote.domain);
    assert.deepEqual(
      (snapshots[0].activity.payload as any).snapshot.members.map((member: any) => member.userGuid),
      [alice.guid],
    );
  });
});
