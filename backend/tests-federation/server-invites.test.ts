/** Directed invites must keep their card and recipient restrictions across real instance boundaries. */
import { before, describe, it } from "mocha";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  SocketEventType,
  SocketManager,
  type ChannelMessageInviteUpdatedEvent,
  type IChannel,
  type IMessage,
  type IMessageServerInvite,
  type IServer,
  type IUserSimple,
} from "@refract-chat/sdk";

interface Instance {
  name: string;
  domain: string;
  origin: string;
  api: string;
}

interface Session {
  instance: Instance;
  token: string;
  user: IUserSimple;
}

const [A, B, C]: Instance[] = JSON.parse(process.env.FEDERATION_INSTANCES || "[]");

async function request(instance: Instance, path: string, token?: string, method = "GET", body?: unknown) {
  const response = await fetch(`${instance.api}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: response.status, json: (await response.json()) as any };
}

async function api(session: Session, path: string, method = "GET", body?: unknown) {
  const result = await request(session.instance, path, session.token, method, body);
  assert.ok(result.status >= 200 && result.status < 300, `${method} ${path}: ${JSON.stringify(result)}`);
  return result.json;
}

/** Poll delivered state; these bounds detect a stuck transport, not a machine's speed. */
async function eventually<T>(label: string, check: () => Promise<T | undefined | false>): Promise<T> {
  const deadline = Date.now() + 45_000;
  do {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  throw new Error(`timed out waiting for ${label}`);
}

async function register(instance: Instance): Promise<Session> {
  const { status, json } = await request(instance, "/auth/email/register", undefined, "POST", {
    email: `invite-${randomUUID().slice(0, 20)}@example.test`,
    password: "federated-invite-fixture-password",
  });
  assert.equal(status, 200, JSON.stringify(json));
  const session = { instance, token: json.token, user: json.user };
  // Invite scenarios discover users before they share a server.
  const profile = await api(session, "/user", "PATCH", { searchVisibility: "everyone" });
  assert.equal(profile.success, true);
  assert.equal(profile.user.searchVisibility, "everyone");
  return session;
}

async function userCopy(viewer: Session, peer: Session): Promise<IUserSimple> {
  const { users } = await api(viewer, `/user/search?q=${encodeURIComponent(peer.user.guid)}`);
  const user = users.find((entry: IUserSimple) => entry.guid === peer.user.guid);
  assert.ok(user, `missing user copy on ${viewer.instance.name}`);
  return user;
}

async function befriend(sender: Session, recipient: Session) {
  const copy = await userCopy(sender, recipient);
  await api(sender, "/friends/request", "POST", { recipientGuid: copy.guid });
  const incoming = await eventually("incoming friend request", async () => {
    const { requests } = await api(recipient, "/friends/requests/incoming");
    return requests.find((entry: any) => entry.user.guid === sender.user.guid);
  });
  await api(recipient, `/friends/${incoming.id}/accept`, "PATCH");
  await eventually("accepted friendship at sender", async () => {
    const { friendships } = await api(sender, "/friends");
    return friendships.some((entry: any) => entry.user.guid === recipient.user.guid && entry.status === "ACCEPTED");
  });
  return copy;
}

async function channelCopy(session: Session, guid: string): Promise<IChannel> {
  return eventually(`DM on ${session.instance.name}`, async () => {
    const { channels } = await api(session, "/channel/private");
    return channels.find((channel: IChannel) => channel.guid === guid);
  });
}

async function messageCopy(
  session: Session,
  channel: IChannel,
  guid: string,
  status: IMessageServerInvite["status"],
): Promise<IMessage> {
  return eventually(`${status} invite card on ${session.instance.name}`, async () => {
    const { items } = await api(session, `/message/channel/${channel.id}`);
    return items.find((message: IMessage) => message.guid === guid && message.invite?.status === status);
  });
}

async function memberServer(session: Session, guid: string): Promise<IServer | undefined> {
  const { servers } = await api(session, "/server/list");
  return servers.find((server: IServer) => server.guid === guid);
}

function assertCard(message: IMessage, inviter: IUserSimple, invitee: IUserSimple, name: string) {
  assert.ok(message.invite, "the remote message must carry a card, not only its plain-text fallback");
  assert.equal(message.invite.status, "pending");
  assert.ok(Number.isInteger(message.invite.id) && message.invite.id! > 0, "an actionable home-local invite id");
  assert.equal(message.invite.inviterId, inviter.id);
  assert.equal(message.invite.inviteeId, invitee.id);
  assert.equal(message.invite.serverName, name);
  assert.equal(message.author?.guid, inviter.guid);
}

// a 1×1 PNG
const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

async function setBanner(owner: Session, serverId: number): Promise<{ guid: string; url: string }> {
  const { media } = await api(owner, "/media/pending", "POST", {
    mediaType: "server_banner",
    file: `data:image/png;base64,${TINY_PNG}`,
    filename: "banner.png",
  });
  await api(owner, `/server/${serverId}`, "PATCH", { banner: media.id });
  return media;
}

/** The card shows the banner, from the viewer's own instance, with the bytes its owner holds. */
async function assertBannerShown(viewer: Session, message: IMessage, banner: { guid: string }) {
  const url = message.invite?.serverBanner?.url;
  assert.equal(url, `/api/v1/media/server_banner/${banner.guid}`);
  const response = await fetch(`${viewer.instance.origin}${url}`, {
    headers: { authorization: `Bearer ${viewer.token}` },
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, `${url} on ${viewer.instance.name}`);
  assert.match(response.headers.get("content-type") ?? "", /^image\//);
}

async function setupPair(dmOwner: "sender" | "recipient") {
  const sender = await register(A);
  const recipient = await register(B);
  const recipientOnA = await befriend(sender, recipient);
  const senderOnB = await userCopy(recipient, sender);
  const owner = dmOwner === "sender" ? sender : recipient;
  const peer = dmOwner === "sender" ? recipientOnA : senderOnB;
  const { channel } = await api(owner, "/channel/private", "POST", { userGuids: [peer.guid] });
  const senderChannel = await channelCopy(sender, channel.guid);
  const recipientChannel = await channelCopy(recipient, channel.guid);
  assert.ok(channel.guid.startsWith(`channel:${owner.instance.domain}:`));
  return { sender, recipient, recipientOnA, senderOnB, senderChannel, recipientChannel };
}

async function remoteServerFixture() {
  const pair = await setupPair("recipient");
  const host = await register(C ?? B);
  const { server } = await api(host, "/server", "POST", { name: `Remote host ${randomUUID()}` });
  // Invite links only establish the inviter's membership; the invitation under test is recipient-only.
  const { link } = await api(host, `/server/${server.id}/invite-links`, "POST", {});
  const joined = await api(pair.sender, `/server/invite-links/${link.code}/join`, "POST", {
    instance: host.instance.domain,
  });
  const inviterOnHost = await userCopy(host, pair.sender);
  const { roles } = await api(host, `/role/${server.id}`);
  const moderator = roles.find((role: any) => role.systemKey === "moderator");
  const member = roles.find((role: any) => role.systemKey === "member");
  assert.ok(moderator && member);
  await api(host, `/role/${server.id}/member/${inviterOnHost.guid}`, "PUT", { roleIds: [moderator.id] });
  await eventually("remote inviter permission", async () => {
    const { serverIds } = await api(pair.sender, `/server/invitable/${pair.recipientOnA.guid}`);
    return serverIds.includes(joined.serverId);
  });
  return {
    ...pair,
    host,
    server: server as IServer,
    inviterServerId: joined.serverId,
    inviterOnHost,
    memberRoleId: member.id,
  };
}

describe("directed server invites across real instances", function () {
  this.timeout(180_000);

  before(() => assert.ok(A && B, "run with `yarn test:federation` to supply isolated instances"));

  it("delivers an actionable card, joins on acceptance, and updates both histories and the inviter's socket", async () => {
    const pair = await setupPair("sender");
    const { sender, recipient, recipientOnA, senderOnB, senderChannel, recipientChannel } = pair;
    // Occupy recipient-local IDs with an unrelated real invite. Reusing the owner's numeric IDs
    // would now address a different server/invite, even though each looks valid in isolation.
    const stranger = await register(B);
    await befriend(recipient, stranger);
    const { server: unrelatedServer } = await api(recipient, "/server", "POST", { name: "Unrelated local server" });
    const { message: unrelatedInvite } = await api(recipient, `/server/${unrelatedServer.id}/invites`, "POST", {
      userGuid: stranger.user.guid,
    });
    const { server, channels } = await api(sender, "/server", "POST", { name: "Directed remote invite" });
    const welcome = await api(sender, `/message/channel/${channels.text.id}`, "POST", { content: "Before you joined" });
    const { message: sent } = await api(sender, `/server/${server.id}/invites`, "POST", {
      userGuid: recipientOnA.guid,
    });
    assertCard(sent, sender.user, recipientOnA, server.name);
    const received = await messageCopy(recipient, recipientChannel, sent.guid, "pending");
    assertCard(received, senderOnB, recipient.user, server.name);
    assert.notEqual(received.invite!.id, unrelatedInvite.invite.id);
    assert.notEqual(received.invite!.serverId, unrelatedServer.id);
    assert.equal(
      await memberServer(recipient, server.guid),
      undefined,
      "receiving an invitation must not join the server",
    );

    const denied = await request(B, `/server/invites/${received.invite!.id}/accept`, stranger.token, "POST", {});
    assert.equal(denied.status, 404, JSON.stringify(denied.json));
    assert.equal(await memberServer(stranger, server.guid), undefined);

    const socket = new SocketManager();
    const updates: ChannelMessageInviteUpdatedEvent[] = [];
    const off = socket.on(SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED, (event: ChannelMessageInviteUpdatedEvent) => {
      updates.push(event);
    });
    try {
      socket.ensureConnected(A.origin, sender.token);
      await eventually("inviter socket", async () => socket.isConnected);
      const accepted = await api(recipient, `/server/invites/${received.invite!.id}/accept`, "POST", {});
      assert.equal(accepted.invite.status, "accepted");
      assert.equal(accepted.invite.id, null);
      assert.equal(accepted.invite.inviteeId, recipient.user.id);
      const joined = await memberServer(recipient, server.guid);
      assert.ok(joined, "acceptance must admit the local recipient to the remote server snapshot");
      assert.equal(joined.id, accepted.serverId);
      assert.equal(joined.instance, A.domain);
      assert.ok(joined.members.some((member) => member.user.guid === recipient.user.guid));
      const atOwner = await memberServer(sender, server.guid);
      assert.ok(atOwner!.members.some((member) => member.user.guid === recipient.user.guid));
      const { channels: copiedChannels } = await api(recipient, `/channel/server/${joined.id}`);
      const text = copiedChannels.find((channel: IChannel) => channel.guid === channels.text.guid);
      assert.ok(text, "joining must load the server channels");
      const history = await api(recipient, `/message/channel/${text.id}`);
      assert.ok(history.items.some((message: IMessage) => message.guid === welcome.message.guid));
      const updated = await eventually("accepted card on inviter socket", async () =>
        updates.find((event) => event.messageId === sent.id && event.invite.status === "accepted"),
      );
      assert.equal(updated.channelId, senderChannel.id);
      assert.equal(updated.invite.inviteeId, recipientOnA.id);
      for (const [session, channel] of [
        [sender, senderChannel],
        [recipient, recipientChannel],
      ] as const) {
        const stored = await messageCopy(session, channel, sent.guid, "accepted");
        assert.equal(stored.invite!.id, null);
      }
      const unrelatedHistory = await api(recipient, `/message/channel/${unrelatedInvite.channelId}`);
      assert.equal(
        unrelatedHistory.items.find((message: IMessage) => message.guid === unrelatedInvite.guid)?.invite.status,
        "pending",
      );
      const repeated = await api(recipient, `/server/invites/${received.invite!.id}/accept`, "POST", {});
      assert.equal(repeated.serverId, joined.id, "retrying an accepted request returns the same membership");
      await api(recipient, `/server/${joined.id}/leave`, "DELETE");
      const afterLeaving = await request(
        B,
        `/server/invites/${received.invite!.id}/accept`,
        recipient.token,
        "POST",
        {},
      );
      assert.equal(afterLeaving.status, 410, JSON.stringify(afterLeaving.json));
      const inaccessible = await request(B, `/message/channel/${text.id}`, recipient.token);
      assert.equal(
        inaccessible.status,
        403,
        "retained invitation metadata must not preserve channel access after leaving",
      );
      assert.equal(
        await memberServer(recipient, server.guid),
        undefined,
        "an old accepted card cannot rejoin after leaving",
      );
      assert.ok(
        !(await memberServer(sender, server.guid))!.members.some((member) => member.user.guid === recipient.user.guid),
      );
    } finally {
      off();
      socket.disconnect();
    }
  });

  it("sends through an existing recipient-owned DM and keeps a declined invite closed on both homes", async () => {
    const { sender, recipient, recipientOnA, senderOnB, senderChannel, recipientChannel } =
      await setupPair("recipient");
    const { server } = await api(sender, "/server", "POST", { name: "Recipient owns the conversation" });
    const banner = await setBanner(sender, server.id);
    const { message: sent } = await api(sender, `/server/${server.id}/invites`, "POST", {
      userGuid: recipientOnA.guid,
    });
    assert.equal(sent.channelId, senderChannel.id, "reuse the existing remote-owned conversation");
    assert.equal(sent.invite.serverBanner?.url, banner.url);
    const received = await messageCopy(recipient, recipientChannel, sent.guid, "pending");
    assertCard(received, senderOnB, recipient.user, server.name);
    await assertBannerShown(recipient, received, banner);
    const duplicate = await request(A, `/server/${server.id}/invites`, sender.token, "POST", {
      userGuid: recipientOnA.guid,
    });
    assert.equal(duplicate.status, 409, JSON.stringify(duplicate.json));
    const denied = await request(A, `/server/invites/${sent.invite.id}/decline`, sender.token, "POST", {});
    assert.equal(denied.status, 404, JSON.stringify(denied.json));
    const declined = await api(recipient, `/server/invites/${received.invite!.id}/decline`, "POST", {});
    assert.equal(declined.invite.status, "declined");
    for (const [session, channel] of [
      [sender, senderChannel],
      [recipient, recipientChannel],
    ] as const) {
      const stored = await messageCopy(session, channel, sent.guid, "declined");
      assert.equal(stored.invite!.id, null);
    }
    const late = await request(B, `/server/invites/${received.invite!.id}/accept`, recipient.token, "POST", {});
    assert.equal(late.status, 404, JSON.stringify(late.json));
    assert.equal(await memberServer(recipient, server.guid), undefined);
    const menu = await api(sender, `/server/invitable/${recipientOnA.guid}`);
    assert.ok(menu.serverIds.includes(server.id), "declining must make the server available to invite again");
    assert.ok(!menu.pendingServerIds.includes(server.id));
    // the copy here was made for the first card; the next one brings the banner the server has now
    const newBanner = await setBanner(sender, server.id);
    const replacement = await api(sender, `/server/${server.id}/invites`, "POST", { userGuid: recipientOnA.guid });
    assert.notEqual(replacement.message.guid, sent.guid);
    const replaced = await messageCopy(recipient, recipientChannel, replacement.message.guid, "pending");
    await assertBannerShown(recipient, replaced, newBanner);
  });

  it("lets a remote member invite a friend to the server owner's instance", async () => {
    const fixture = await remoteServerFixture();
    const {
      sender,
      recipient,
      recipientOnA,
      senderOnB,
      recipientChannel,
      senderChannel,
      host,
      server,
      inviterServerId,
    } = fixture;
    const { message: sent } = await api(sender, `/server/${inviterServerId}/invites`, "POST", {
      userGuid: recipientOnA.guid,
    });
    assert.equal(sent.invite.serverId, inviterServerId);
    const received = await messageCopy(recipient, recipientChannel, sent.guid, "pending");
    assertCard(received, senderOnB, recipient.user, server.name);
    assert.equal(await memberServer(recipient, server.guid), undefined);
    const accepted = await api(recipient, `/server/invites/${received.invite!.id}/accept`, "POST", {});
    assert.equal(accepted.invite.status, "accepted");
    const joined = await memberServer(recipient, server.guid);
    assert.equal(joined?.id, accepted.serverId);
    assert.ok(
      (await memberServer(host, server.guid))!.members.some((member) => member.user.guid === recipient.user.guid),
    );
    await messageCopy(sender, senderChannel, sent.guid, "accepted");
    await messageCopy(recipient, recipientChannel, sent.guid, "accepted");
  });

  it("joins a server whose history holds a message from a deleted account", async () => {
    // The owner used to send such a message with no author, the recipient's home refused the whole
    // answer, and they were listed as a member there while the server never reached their list.
    const { sender, recipient, recipientOnA, recipientChannel } = await setupPair("sender");
    const { server } = await api(sender, "/server", "POST", { name: `History ${randomUUID()}` });
    const text = (await api(sender, `/channel/server/${server.id}`)).channels.find(
      (channel: IChannel) => channel.type === "SERVER_TEXT",
    );
    const leaver = await register(A);
    const { link } = await api(sender, `/server/${server.id}/invite-links`, "POST", {
      expiresInSeconds: null,
      maxUses: 1,
    });
    await api(leaver, `/server/invite-links/${link.code}/join`, "POST", {});
    await api(leaver, `/message/channel/${text.id}`, "POST", { content: "said before leaving" });
    await api(leaver, "/user", "DELETE", { currentPassword: "federated-invite-fixture-password" });
    await api(sender, `/message/channel/${text.id}`, "POST", { content: "@everyone still here" });

    const { message: sent } = await api(sender, `/server/${server.id}/invites`, "POST", {
      userGuid: recipientOnA.guid,
    });
    const received = await messageCopy(recipient, recipientChannel, sent.guid, "pending");
    const accepted = await api(recipient, `/server/invites/${received.invite!.id}/accept`, "POST", {});
    const joined = await memberServer(recipient, server.guid);
    assert.equal(joined?.id, accepted.serverId);
    const textCopy = (await api(recipient, `/channel/server/${joined!.id}`)).channels.find(
      (channel: IChannel) => channel.guid === text.guid,
    );
    const { items } = await api(recipient, `/message/channel/${textCopy.id}`);
    assert.deepEqual(
      items.map((message: IMessage) => [message.content, message.author?.guid ?? null]),
      [
        ["@everyone still here", sender.user.guid],
        ["said before leaving", null],
      ],
    );
  });

  it("rechecks the inviter's permission at the remote server when the recipient answers", async () => {
    const fixture = await remoteServerFixture();
    const {
      sender,
      recipient,
      recipientOnA,
      recipientChannel,
      senderChannel,
      host,
      server,
      inviterServerId,
      inviterOnHost,
      memberRoleId,
    } = fixture;
    const { message: sent } = await api(sender, `/server/${inviterServerId}/invites`, "POST", {
      userGuid: recipientOnA.guid,
    });
    const received = await messageCopy(recipient, recipientChannel, sent.guid, "pending");
    await api(host, `/role/${server.id}/member/${inviterOnHost.guid}`, "PUT", { roleIds: [memberRoleId] });
    const cancelled = await request(B, `/server/invites/${received.invite!.id}/accept`, recipient.token, "POST", {});
    assert.equal(cancelled.status, 410, JSON.stringify(cancelled.json));
    assert.equal(cancelled.json.error.code, "invite_no_longer_valid");
    assert.equal(await memberServer(recipient, server.guid), undefined);
    assert.ok(
      !(await memberServer(host, server.guid))!.members.some((member) => member.user.guid === recipient.user.guid),
    );
    await messageCopy(sender, senderChannel, sent.guid, "cancelled");
    await messageCopy(recipient, recipientChannel, sent.guid, "cancelled");
  });

  it("withdraws an invitation at the remote server when its DM message is deleted", async () => {
    const { sender, recipient, recipientOnA, recipientChannel, senderChannel, host, server, inviterServerId } =
      await remoteServerFixture();
    const { message: sent } = await api(sender, `/server/${inviterServerId}/invites`, "POST", {
      userGuid: recipientOnA.guid,
    });
    const received = await messageCopy(recipient, recipientChannel, sent.guid, "pending");
    await api(sender, `/message/channel/${senderChannel.id}/${sent.id}`, "DELETE");
    for (const [session, channel] of [
      [sender, senderChannel],
      [recipient, recipientChannel],
    ] as const) {
      await eventually(`deleted invitation on ${session.instance.name}`, async () => {
        const { items } = await api(session, `/message/channel/${channel.id}`);
        return !items.some((message: IMessage) => message.guid === sent.guid);
      });
    }
    const old = await request(B, `/server/invites/${received.invite!.id}/accept`, recipient.token, "POST", {});
    assert.equal(old.status, 404, JSON.stringify(old.json));
    assert.equal(await memberServer(recipient, server.guid), undefined);
    assert.ok(
      !(await memberServer(host, server.guid))!.members.some((member) => member.user.guid === recipient.user.guid),
    );
    const replacement = await api(sender, `/server/${inviterServerId}/invites`, "POST", {
      userGuid: recipientOnA.guid,
    });
    assert.notEqual(replacement.message.guid, sent.guid);
    await messageCopy(recipient, recipientChannel, replacement.message.guid, "pending");
  });
});
