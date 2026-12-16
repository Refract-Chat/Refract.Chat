import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "mocha";
import {
  SchemaError,
  checkActivity,
  checkResponse,
  federatedMessage,
  requestBodies,
} from "../../src/federation/schema";

const LOCAL = "recipient.example";
const OWNER = "server.example";
const SENDER = "sender.example";
const DM = "dm.example";
const NOW = "2026-11-03T00:00:00.000Z";
const guid = (type: string, domain = OWNER) => `${type}:${domain}:${randomUUID()}`;
const invite = () => ({
  guid: guid("invite"),
  server: { guid: guid("server"), name: "Invite fixture", icon: null, banner: null },
  inviterGuid: guid("user", SENDER),
  inviteeGuid: guid("user", LOCAL),
  status: "pending" as const,
  updatedAt: NOW,
});

const snapshot = (serverGuid: string) => ({
  version: Date.parse(NOW),
  server: {
    guid: serverGuid,
    name: "Invite fixture",
    description: null,
    color: null,
    ownerGuid: null,
    defaultRoleGuid: null,
    icon: null,
    banner: null,
  },
  roles: [],
  categories: [],
  channels: [],
  members: [],
  users: [],
});

describe("directed invite federation schemas", () => {
  it("transports a third-instance invitation without treating the DM owner as its authority", () => {
    const value = invite();
    const context = { origin: DM, local: LOCAL, actor: null };
    const message = {
      guid: guid("message", SENDER),
      channelGuid: guid("channel", DM),
      authorGuid: value.inviterGuid,
      content: "Invited you to join Invite fixture",
      replyToGuid: null,
      isEdited: false,
      isUrgent: false,
      mentionEveryone: false,
      mentionUserGuids: [],
      mentionDirectUserGuids: [],
      mentionRoleUserGuids: [],
      hiddenReason: null,
      attachments: [],
      invite: value,
      createdAt: NOW,
      updatedAt: NOW,
    };
    assert.deepEqual(federatedMessage(message, context, "message").invite, value);
    assert.throws(() => checkResponse("directedInvite", DM, LOCAL, { invite: value }), SchemaError);
    assert.throws(
      () => federatedMessage({ ...message, authorGuid: guid("user", SENDER) }, context, "message"),
      SchemaError,
    );
    assert.throws(
      () =>
        federatedMessage(
          { ...message, guid: guid("message", DM), authorGuid: null, systemType: "member_joined" },
          context,
          "message",
        ),
      SchemaError,
    );
  });

  it("accepts authoritative changes only from the server owner and validates the participants", () => {
    const value = invite();
    const event = (origin: string, entry = value) => ({
      id: guid("activity", origin),
      type: "server.invite.updated",
      origin,
      actor: null,
      createdAt: NOW,
      payload: { invite: entry },
    });
    assert.deepEqual(checkActivity(OWNER, LOCAL, event(OWNER)).payload, { invite: value });
    assert.throws(() => checkActivity(SENDER, LOCAL, event(SENDER)), SchemaError);
    for (const invalid of [
      { ...value, guid: guid("invite", SENDER) },
      { ...value, inviteeGuid: value.inviterGuid },
      { ...value, status: "joined" },
      { ...value, inviteeGuid: guid("server", LOCAL) },
    ]) {
      assert.throws(() => checkResponse("directedInvite", OWNER, LOCAL, { invite: invalid }), SchemaError);
    }
  });

  it("carries the server's banner only when its owner holds it, and takes an older owner's without one", () => {
    const value = invite();
    const banner = (domain: string) => ({
      guid: guid("media", domain),
      mediaType: "server_banner",
      extension: "png",
      fileName: "banner.png",
      size: 68,
    });
    const own = { ...value, server: { ...value.server, banner: banner(OWNER) } };
    assert.deepEqual(
      checkResponse("directedInvite", OWNER, LOCAL, { invite: own }).invite.server.banner,
      own.server.banner,
    );
    const { banner: _omitted, ...olderServer } = value.server;
    assert.equal(
      checkResponse("directedInvite", OWNER, LOCAL, { invite: { ...value, server: olderServer } }).invite.server.banner,
      undefined,
    );
    for (const server of [
      { ...value.server, banner: banner(SENDER) },
      { ...value.server, banner: { ...banner(OWNER), mediaType: "server_icon" } },
      { ...value.server, banner: { ...banner(OWNER), extension: "webm" } },
    ]) {
      assert.throws(() => checkResponse("directedInvite", OWNER, LOCAL, { invite: { ...value, server } }), SchemaError);
    }
  });

  it("binds an admission snapshot to the accepted invitation's exact server", () => {
    const value = { ...invite(), status: "accepted" };
    const answer = { invite: value, snapshot: snapshot(value.server.guid), messages: [] };
    assert.equal(checkResponse("directedInviteAnswer", OWNER, LOCAL, answer).snapshot?.server.guid, value.server.guid);
    assert.throws(
      () => checkResponse("directedInviteAnswer", OWNER, LOCAL, { ...answer, snapshot: snapshot(guid("server")) }),
      SchemaError,
    );
    for (const status of ["pending", "declined", "cancelled"]) {
      assert.throws(
        () => checkResponse("directedInviteAnswer", OWNER, LOCAL, { ...answer, invite: { ...value, status } }),
        SchemaError,
      );
    }
  });

  it("only forwards an invite reference and strips client-supplied authority/status data", () => {
    const value = invite();
    const checked = requestBodies.sendMessage(
      { guid: guid("message", SENDER), content: "Invite", inviteGuid: value.guid, invite: value, status: "accepted" },
      { origin: SENDER, local: DM, actor: value.inviterGuid },
      "body",
    );
    assert.equal(checked.inviteGuid, value.guid);
    assert.equal("invite" in checked, false);
    assert.equal("status" in checked, false);
  });

  it("binds invitation issue retries to a request identity minted by the sender's home", () => {
    const context = { origin: SENDER, local: OWNER, actor: guid("user", SENDER) };
    const requestId = guid("message", SENDER);
    const body = { inviteeGuid: guid("user", LOCAL), requestId };
    assert.equal(requestBodies.issueServerInvite(body, context, "body").requestId, requestId);
    assert.throws(
      () => requestBodies.issueServerInvite({ ...body, requestId: guid("message", LOCAL) }, context, "body"),
      SchemaError,
    );
    assert.throws(
      () => requestBodies.issueServerInvite({ ...body, requestId: guid("invite", SENDER) }, context, "body"),
      SchemaError,
    );
  });
});
