import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { after, afterEach, before, beforeEach, describe, it } from "mocha";
import type { IFederatedMessage, IFederatedServerInvite } from "@refract-chat/sdk";

import database from "../../models";
import ServerInviteService from "../../src/services/serverInvite";
import ServerService from "../../src/services/server";
import ChannelService from "../../src/services/channel";
import ServerDeletionService from "../../src/services/serverDeletion";
import FederationMessages from "../../src/federation/messages";
import { InboxRejection } from "../../src/federation/inbox";
import { FederationRequestError } from "../../src/federation/client";
import { createTestServer, createTestUser, befriend } from "../helpers";
import { captureFederation, enableFederation, FakeInstance, LOCAL, resetFederationStubs } from "../federation/fixtures";

describe("directed invite delivery recovery", () => {
  let sender: any, recipient: any, server: any;
  let httpServer: HttpServer;

  before(async () => {
    ({ httpServer } = await createTestServer());
  });
  after(() => {
    httpServer.close();
  });

  beforeEach(async () => {
    enableFederation();
    const first = await createTestUser("delivery-sender@test.com");
    const second = await createTestUser("delivery-recipient@test.com");
    sender = await database.User.findByPk(first.id);
    recipient = await database.User.findByPk(second.id);
    await befriend(sender.id, recipient.id);
    server = (await ServerService.create({ name: "Delivery recovery", createdBy: sender.id })).server;
  });

  afterEach(resetFederationStubs);

  /** Real local mirrors and message application; only the remote HTTP answers are replaced. */
  async function remoteDelivery() {
    const remote = await new FakeInstance("invite-delivery.example").register();
    await recipient.update({
      instanceId: remote.row.id,
      guid: remote.userGuid(),
      username: "recipient@invite-delivery.example",
    });
    await database.Server.update(
      { instanceId: remote.row.id, guid: remote.guid("server") },
      { where: { id: server.id } },
    );
    server = await database.Server.findByPk(server.id);
    const conversation = await ChannelService.createPrivateChannel([sender.id, recipient.id]);
    await database.Channel.update(
      { instanceId: remote.row.id, guid: remote.guid("channel") },
      { where: { id: conversation.id } },
    );
    const channel = await database.Channel.findByPk(conversation.id);
    const issued = new Map<string, IFederatedServerInvite>();
    const state = { lostIssueReplies: 0, failedMessageAttempts: 0, cancelled: [] as string[] };
    const captured = captureFederation(async (domain, method, path, options) => {
      assert.equal(domain, remote.domain);
      assert.equal(options.actor, sender.guid);
      const fail = () =>
        new FederationRequestError(domain, 502, "federation_instance_unreachable", "Simulated lost reply", true);
      if (method === "POST" && path === `/servers/${encodeURIComponent(server.guid)}/directed-invites`) {
        const { requestId, inviteeGuid } = options.body;
        assert.equal(inviteeGuid, recipient.guid);
        assert.match(requestId, new RegExp(`^message:${LOCAL}:`));
        let invite = issued.get(requestId);
        if (!invite) {
          invite = {
            guid: remote.guid("invite"),
            server: { guid: server.guid, name: server.name, icon: null },
            inviterGuid: sender.guid,
            inviteeGuid: recipient.guid,
            status: "pending",
            updatedAt: new Date().toISOString(),
          };
          issued.set(requestId, invite);
        }
        if (state.lostIssueReplies > 0) {
          state.lostIssueReplies--;
          throw fail();
        }
        return { invite };
      }
      if (method === "POST" && path.startsWith("/directed-invites/") && path.endsWith("/cancel")) {
        const invite = [...issued.values()].find(
          (entry) => path === `/directed-invites/${encodeURIComponent(entry.guid)}/cancel`,
        );
        assert.ok(invite);
        invite.status = "cancelled";
        invite.updatedAt = new Date(Date.parse(invite.updatedAt) + 1).toISOString();
        state.cancelled.push(invite.guid);
        return { invite };
      }
      if (method === "POST" && path === `/channels/${encodeURIComponent(channel.guid)}/messages`) {
        if (state.failedMessageAttempts > 0) {
          state.failedMessageAttempts--;
          throw fail();
        }
        const invite = [...issued.values()].find((entry) => entry.guid === options.body.inviteGuid);
        assert.ok(invite);
        assert.equal(invite.status, "pending");
        const now = new Date().toISOString();
        return {
          message: {
            guid: options.body.guid,
            channelGuid: channel.guid,
            authorGuid: sender.guid,
            content: options.body.content,
            replyToGuid: null,
            isEdited: false,
            isUrgent: false,
            mentionEveryone: false,
            mentionUserGuids: [],
            mentionDirectUserGuids: [],
            mentionRoleUserGuids: [],
            hiddenReason: null,
            attachments: [],
            invite,
            createdAt: now,
            updatedAt: now,
          },
        };
      }
      throw new Error(`Unexpected remote request: ${method} ${path}`);
    });
    return { issued, state, captured, channel, remote };
  }

  it("the owner replays a lost issue response only for the original request's server and recipient", async () => {
    const requestId = `message:${LOCAL}:${randomUUID()}`;
    const first = await ServerInviteService.issue(server.id, sender.id, recipient.id, requestId);
    assert.ok(!("problem" in first));
    // The first answer never reached the requester; repeating its identity must recover the same pending row.
    const retry = await ServerInviteService.issue(server.id, sender.id, recipient.id, requestId);
    assert.ok(!("problem" in retry));
    assert.equal(retry.invite.id, first.invite.id);
    assert.equal(retry.wire.guid, first.wire.guid);
    assert.equal(await database.ServerInvite.count(), 1);
    const other = await createTestUser("delivery-other@test.com");
    const mismatch = await ServerInviteService.issue(server.id, sender.id, other.id, requestId);
    assert.ok("problem" in mismatch);
    assert.equal(mismatch.problem.code, "invite_not_found");
    assert.equal(await database.ServerInvite.count(), 1);
  });

  it("retrying a lost remote issue response delivers one actionable card using the same request identity", async () => {
    const remote = await remoteDelivery();
    remote.state.lostIssueReplies = 1;
    await assert.rejects(ServerInviteService.send(server.id, sender.id, recipient.id), FederationRequestError);
    assert.equal(remote.issued.size, 1, "the remote owner already committed its invitation");
    assert.equal(await database.ServerInvite.count(), 0, "no mirror exists until the owner reply arrives");
    const retried = await ServerInviteService.send(server.id, sender.id, recipient.id);
    assert.ok(!("problem" in retried), JSON.stringify(retried));
    assert.equal(retried.message.invite.status, "pending");
    assert.equal(retried.message.invite.inviteeId, recipient.id);
    assert.equal(remote.issued.size, 1);
    const requests = remote.captured.requests.filter((request) => request.path.endsWith("/directed-invites"));
    assert.equal(requests.length, 2);
    assert.equal(requests[0].options.body.requestId, requests[1].options.body.requestId);
    assert.equal(retried.message.guid, requests[0].options.body.requestId);
    assert.equal(await database.Message.count({ where: { channelId: remote.channel.id } }), 1);
    assert.equal(await database.ServerInvite.count({ where: { status: "pending" } }), 1);
    const duplicate = await ServerInviteService.send(server.id, sender.id, recipient.id);
    assert.ok("problem" in duplicate);
    assert.equal(duplicate.problem.code, "invite_already_sent");
  });

  it("failed forwarding cancels the undelivered invite and permits a new successful attempt", async () => {
    const remote = await remoteDelivery();
    remote.state.failedMessageAttempts = 2; // both bounded attempts made by FederationMessages.forwardSend
    await assert.rejects(ServerInviteService.send(server.id, sender.id, recipient.id), FederationRequestError);
    assert.equal(remote.state.cancelled.length, 1);
    assert.equal(await database.ServerInvite.count({ where: { status: "pending" } }), 0);
    assert.equal(await database.Message.count({ where: { channelId: remote.channel.id } }), 0);
    const retried = await ServerInviteService.send(server.id, sender.id, recipient.id);
    assert.ok(!("problem" in retried), JSON.stringify(retried));
    assert.equal(retried.message.invite.status, "pending");
    assert.equal(retried.message.invite.inviteeId, recipient.id);
    assert.equal(remote.issued.size, 2);
    assert.equal([...remote.issued.values()].filter((invite) => invite.status === "pending").length, 1);
    const requests = remote.captured.requests.filter((request) => request.path.endsWith("/directed-invites"));
    assert.notEqual(requests[0].options.body.requestId, requests[1].options.body.requestId);
    assert.equal(await database.Message.count({ where: { channelId: remote.channel.id } }), 1);
    assert.equal(await database.ServerInvite.count({ where: { status: "pending" } }), 1);
  });

  it("keeps one invitation card when the inbox overtakes a reply verifying its third-instance owner", async () => {
    const { channel, remote: dmOwner } = await remoteDelivery();
    const serverOwner = await new FakeInstance("third-owner.example").register();
    const invite: IFederatedServerInvite = {
      guid: serverOwner.guid("invite"),
      server: { guid: serverOwner.guid("server"), name: "Third-instance server", icon: null },
      inviterGuid: sender.guid,
      inviteeGuid: recipient.guid,
      status: "pending",
      updatedAt: new Date().toISOString(),
    };
    let started!: () => void;
    let release!: () => void;
    const verifying = new Promise<void>((resolve) => (started = resolve));
    const reply = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    captureFederation(async (domain, method, path) => {
      assert.equal(domain, serverOwner.domain);
      assert.equal(method, "GET");
      assert.equal(path, `/directed-invites/${encodeURIComponent(invite.guid)}`);
      if (++reads === 1) {
        started();
        await reply;
      }
      return { invite };
    });
    const message: IFederatedMessage = {
      guid: `message:${LOCAL}:${randomUUID()}`,
      channelGuid: channel.guid,
      authorGuid: sender.guid,
      content: "Invited you to join Third-instance server",
      replyToGuid: null,
      isEdited: false,
      isUrgent: false,
      mentionEveryone: false,
      mentionUserGuids: [],
      mentionDirectUserGuids: [],
      mentionRoleUserGuids: [],
      hiddenReason: null,
      attachments: [],
      invite,
      createdAt: invite.updatedAt,
      updatedAt: invite.updatedAt,
    };
    // Pause the reply after it saw no existing message, while the inbox copy
    // completes its own owner verification and binds this same invitation.
    const delayed = FederationMessages.apply(dmOwner.row, message);
    let first;
    try {
      await verifying;
      first = await FederationMessages.apply(dmOwner.row, message);
      assert.ok(first?.created);
    } finally {
      release();
    }
    const replayed = await delayed;
    assert.equal(replayed?.id, first.id);
    assert.equal(replayed?.created, false);
    assert.equal(await database.Message.count({ where: { channelId: channel.id } }), 1);
    const mirror = await database.ServerInvite.findOne({ where: { guid: invite.guid } });
    assert.equal(mirror?.messageId, first.id);
    assert.equal((await ServerInviteService.cardsFor([first.id]))[0].invite.status, "pending");

    await assert.rejects(
      FederationMessages.apply(dmOwner.row, { ...message, guid: `message:${LOCAL}:${randomUUID()}` }),
      { name: "Error", message: "invitation already belongs to another message" },
    );
    assert.equal(await database.Message.count({ where: { channelId: channel.id } }), 1);
    assert.equal((await mirror!.reload()).messageId, first.id);
  });

  it("verified terminal history survives a deleted third-instance server but cannot authorize another card", async () => {
    const { channel, remote: dmOwner } = await remoteDelivery();
    const serverOwner = await new FakeInstance("third-owner.example").register();
    const pending: IFederatedServerInvite = {
      guid: serverOwner.guid("invite"),
      server: { guid: serverOwner.guid("server"), name: "Deleted third-instance server", icon: null },
      inviterGuid: sender.guid,
      inviteeGuid: recipient.guid,
      status: "pending",
      updatedAt: new Date().toISOString(),
    };
    let deleted = false;
    const captured = captureFederation(async (domain, method, path) => {
      assert.equal(domain, serverOwner.domain);
      assert.equal(method, "GET");
      assert.equal(path, `/directed-invites/${encodeURIComponent(pending.guid)}`);
      if (deleted) throw new FederationRequestError(domain, 404, "invite_not_found", "Server deleted", false);
      return { invite: pending };
    });
    const message: IFederatedMessage = {
      guid: `message:${LOCAL}:${randomUUID()}`,
      channelGuid: channel.guid,
      authorGuid: sender.guid,
      content: "Invited you to join Deleted third-instance server",
      replyToGuid: null,
      isEdited: false,
      isUrgent: false,
      mentionEveryone: false,
      mentionUserGuids: [],
      mentionDirectUserGuids: [],
      mentionRoleUserGuids: [],
      hiddenReason: null,
      attachments: [],
      invite: pending,
      createdAt: pending.updatedAt,
      updatedAt: pending.updatedAt,
    };
    const first = await FederationMessages.apply(dmOwner.row, message);
    assert.ok(first);
    assert.equal(captured.requests.length, 1, "the third-instance reference is verified with its owner initially");
    const mirror = await database.ServerInvite.findOne({ where: { messageId: first.id } });
    assert.ok(mirror);
    const terminal = {
      ...pending,
      status: "cancelled" as const,
      updatedAt: new Date(Date.parse(pending.updatedAt) + 1).toISOString(),
    };
    await ServerInviteService.applyUpdate(serverOwner.row, terminal);
    await ServerDeletionService.deleteServer(mirror.serverId);
    assert.equal(await database.ServerInvite.findByPk(mirror.id), null);
    assert.equal(await database.Server.findByPk(mirror.serverId), null);
    deleted = true;

    const history = await FederationMessages.apply(dmOwner.row, message);
    assert.equal(history?.id, first.id);
    assert.equal(captured.requests.length, 1, "a previously verified terminal card does not read the deleted owner");
    assert.equal((await ServerInviteService.cardsFor([first.id]))[0].invite.status, "cancelled");

    await assert.rejects(
      FederationMessages.apply(dmOwner.row, { ...message, invite: { ...terminal, guid: serverOwner.guid("invite") } }),
      InboxRejection,
    );
    await assert.rejects(
      FederationMessages.apply(dmOwner.row, { ...message, guid: `message:${LOCAL}:${randomUUID()}`, invite: terminal }),
      FederationRequestError,
    );
    assert.equal(captured.requests.length, 2, "an unbound terminal claim still needs the authoritative owner");
    assert.equal(await database.Message.count({ where: { channelId: channel.id } }), 1);
  });
});
