import { after, before, describe, it } from "mocha";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  ApiService,
  ChannelType,
  FriendshipStatus,
  SocketEventType,
  SocketManager,
  type IChannel,
  type IMessage,
  type IUserSimple,
} from "@refract-chat/sdk";

interface IInstance {
  name: string;
  domain: string;
  origin: string;
  api: string;
}

type RequestConfig = Parameters<ApiService["get"]>[1];

// bound the actual sdk requests, not just mocha's wait for their promises.
class TestApiService extends ApiService {
  private bounded(config?: RequestConfig): RequestConfig {
    return { ...config, timeout: 5_000, signal: AbortSignal.timeout(5_000) };
  }

  override get<T = any>(url: string, config?: RequestConfig): Promise<T> {
    return super.get<T>(url, this.bounded(config));
  }

  override post<T = any>(url: string, data?: unknown, config?: RequestConfig): Promise<T> {
    return super.post<T>(url, data, this.bounded(config));
  }

  override patch<T = any>(url: string, data?: unknown, config?: RequestConfig): Promise<T> {
    return super.patch<T>(url, data, this.bounded(config));
  }

  override delete<T = any>(url: string, config?: RequestConfig): Promise<T> {
    return super.delete<T>(url, this.bounded(config));
  }
}

interface ISession {
  instance: IInstance;
  api: TestApiService;
  token: string;
  user: IUserSimple;
}

const [A, B, C]: IInstance[] = JSON.parse(process.env.FEDERATION_INSTANCES || "[]");

async function eventually<T>(label: string, check: () => Promise<T | undefined | false>): Promise<T> {
  const deadline = Date.now() + 15_000;
  do {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 200));
  } while (Date.now() < deadline);
  throw new Error(`timed out waiting for ${label}`);
}

async function register(instance: IInstance, { discoverable = true } = {}): Promise<ISession> {
  const api = new TestApiService();
  api.setBaseURL(instance.api);
  // Keep the email-derived username within federation's 32-character limit.
  const response = await api.auth.register(`sdk-${randomUUID().slice(0, 20)}@example.test`, "sdk-federation-password");
  assert.equal(response.success, true);
  assert.ok(response.token, "registration must issue a home-instance access token");
  assert.ok(response.user, "registration without email verification answers with the account");
  assert.ok(response.user.guid.startsWith(`user:${instance.domain}:`));
  api.setToken(response.token);
  if (discoverable) {
    // These users have no shared server; friend lookup needs an explicit opt-in.
    const profile = await api.user.updateUserProfile({ searchVisibility: "everyone" });
    assert.equal(profile.success, true);
    assert.equal(profile.user.searchVisibility, "everyone");
  }
  return { instance, api, token: response.token, user: response.user };
}

async function findRemote(viewer: ISession, remote: ISession): Promise<IUserSimple> {
  const address = `${remote.user.username}@${remote.instance.domain}`;
  const { users } = await viewer.api.user.searchUsers(address);
  const copy = users.find((user) => user.guid === remote.user.guid);
  assert.ok(copy, `missing ${address} on ${viewer.instance.name}`);
  assert.equal(copy.username, address);
  assert.equal(copy.instance, remote.instance.domain);
  return copy;
}

async function befriend(sender: ISession, recipient: ISession): Promise<IUserSimple> {
  const copy = await findRemote(sender, recipient);
  const sent = await sender.api.friends.sendFriendRequest(copy.guid);
  assert.equal(sent.success, true);
  assert.equal(sent.friendship.status, FriendshipStatus.PENDING);
  const incoming = await eventually("remote incoming friend request", async () => {
    const { requests } = await recipient.api.friends.getIncomingFriendRequests();
    return requests.find((request) => request.user.guid === sender.user.guid);
  });
  assert.equal(incoming.status, FriendshipStatus.PENDING);
  assert.equal(incoming.user.username, `${sender.user.username}@${sender.instance.domain}`);
  assert.equal((await recipient.api.friends.acceptFriendRequest(incoming.id)).success, true);
  for (const [home, peer] of [
    [sender, recipient],
    [recipient, sender],
  ]) {
    const friendship = await eventually("accepted friendship on both homes", async () => {
      const { friendships } = await home.api.friends.getFriends();
      return friendships.find(
        (entry) => entry.user.guid === peer.user.guid && entry.status === FriendshipStatus.ACCEPTED,
      );
    });
    assert.equal(friendship.user.instance, peer.instance.domain);
  }
  return copy;
}

async function channelCopy(session: ISession, guid: string): Promise<IChannel> {
  return eventually(`channel copy on ${session.instance.name}`, async () => {
    const { channels } = await session.api.channel.getPrivateChannels();
    return channels.find((channel) => channel.guid === guid);
  });
}

async function messageCopy(session: ISession, channel: IChannel, guid: string, content: string): Promise<IMessage> {
  return eventually(`message ${guid} on ${session.instance.name}`, async () => {
    const { items } = await session.api.message.getChannelMessages(channel.id);
    return items.find((message) => message.guid === guid && message.content === content);
  });
}

function assertIdentity(message: IMessage, channel: IChannel, author: IUserSimple): void {
  assert.equal(message.channelId, channel.id);
  assert.equal(message.createdBy, author.id);
  assert.equal(message.author?.id, author.id);
  assert.equal(message.author?.guid, author.guid);
}

describe("real federation through the sdk", function () {
  this.timeout(120_000);

  let alice: ISession;
  let bob: ISession;
  let bobOnA: IUserSimple;
  let aliceOnB: IUserSimple;
  let dmOnA: IChannel;
  let dmOnB: IChannel;
  let fromA: IMessage;
  let fromB: IMessage;
  const sockets = new Set<SocketManager>();

  before(async () => {
    assert.ok(A && B, "FEDERATION_INSTANCES must supply at least two running instances");
    alice = await register(A);
    bob = await register(B);
  });

  after(() => {
    for (const socket of sockets) socket.disconnect();
    sockets.clear();
  });

  it("keeps fresh accounts hidden from remote search until they opt in", async () => {
    const privateUser = await register(B, { discoverable: false });
    const profile = await privateUser.api.auth.getCurrentUser();
    assert.equal(profile.user.searchVisibility, "mutual_servers");
    const address = `${privateUser.user.username}@${B.domain}`;
    for (const query of [address, privateUser.user.guid]) {
      const { users } = await alice.api.user.searchUsers(query);
      assert.deepEqual(users, [], `default privacy must hide ${query} from a remote stranger`);
    }
    const updated = await privateUser.api.user.updateUserProfile({ searchVisibility: "everyone" });
    assert.equal(updated.success, true);
    assert.equal(updated.user.searchVisibility, "everyone");
    await findRemote(alice, privateUser);
  });

  it("sends and accepts a remote friend request using each user's home client", async () => {
    bobOnA = await befriend(alice, bob);
    aliceOnB = await findRemote(bob, alice);
  });

  it("creates a shared DM and sends messages in both directions with local identities", async () => {
    const created = await alice.api.channel.createPrivateChannel({ userGuids: [bobOnA.guid] });
    assert.equal(created.success, true);
    dmOnA = created.channel;
    dmOnB = await channelCopy(bob, dmOnA.guid);
    assert.ok(dmOnA.guid.startsWith(`channel:${A.domain}:`));
    assert.equal(dmOnB.instance, A.domain);
    for (const [channel, self, peer] of [
      [dmOnA, alice.user, bobOnA],
      [dmOnB, bob.user, aliceOnB],
    ] as const) {
      assert.deepEqual(
        channel.members?.map((member) => member.userId).sort((a, b) => a - b),
        [self.id, peer.id].sort((a, b) => a - b),
      );
    }

    fromA = (await alice.api.message.sendMessage({ channelId: dmOnA.id, content: "sdk hello from A" })).message;
    assertIdentity(fromA, dmOnA, alice.user);
    assertIdentity(await messageCopy(bob, dmOnB, fromA.guid, fromA.content), dmOnB, aliceOnB);

    fromB = (await bob.api.message.sendMessage({ channelId: dmOnB.id, content: "sdk hello from B" })).message;
    assert.ok(fromB.guid.startsWith(`message:${B.domain}:`), "the replier's own instance names the reply");
    assertIdentity(fromB, dmOnB, bob.user);
    assertIdentity(await messageCopy(alice, dmOnA, fromB.guid, fromB.content), dmOnA, bobOnA);
  });

  it("propagates each author's edits through the owner and remote copy", async () => {
    await alice.api.message.editMessage(dmOnA.id, fromA.id, { content: "sdk edited on A" });
    const editedOnB = await messageCopy(bob, dmOnB, fromA.guid, "sdk edited on A");
    assert.equal(editedOnB.isEdited, true);
    assertIdentity(editedOnB, dmOnB, aliceOnB);

    await bob.api.message.editMessage(dmOnB.id, fromB.id, { content: "sdk edited on B" });
    for (const [session, channel, author] of [
      [alice, dmOnA, bobOnA],
      [bob, dmOnB, bob.user],
    ] as const) {
      const edited = await messageCopy(session, channel, fromB.guid, "sdk edited on B");
      assert.equal(edited.isEdited, true);
      assertIdentity(edited, channel, author);
    }
  });

  it("deletes messages from either home and removes them from both histories", async () => {
    await alice.api.message.deleteMessage(dmOnA.id, fromA.id);
    await bob.api.message.deleteMessage(dmOnB.id, fromB.id);
    for (const [session, channel] of [
      [alice, dmOnA],
      [bob, dmOnB],
    ] as const) {
      await eventually(`both deletions on ${session.instance.name}`, async () => {
        const { items } = await session.api.message.getChannelMessages(channel.id);
        return !items.some((message) => message.guid === fromA.guid || message.guid === fromB.guid);
      });
    }
  });

  it("delivers incoming remote message notifications to home sockets with home-local ids", async () => {
    for (const [sender, source, recipient, target, author] of [
      [alice, dmOnA, bob, dmOnB, aliceOnB],
      [bob, dmOnB, alice, dmOnA, bobOnA],
    ] as const) {
      const socket = new SocketManager();
      sockets.add(socket);
      const received: IMessage[] = [];
      let connectionError: Error | undefined;
      const offMessage = socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, (event: { message: IMessage }) => {
        received.push(event.message);
      });
      const offError = socket.on("connect_error", (error: Error) => {
        connectionError = error;
      });
      try {
        socket.ensureConnected(recipient.instance.origin, recipient.token);
        await eventually("home socket connection", async () => {
          if (connectionError) throw connectionError;
          return socket.isConnected;
        });
        // no channel subscription or history read: this is the home notification path.
        const content = `sdk socket ${randomUUID()}`;
        const { message: sent } = await sender.api.message.sendMessage({ channelId: source.id, content });
        const incoming = await eventually("incoming remote socket message", async () =>
          received.find((message) => message.guid === sent.guid),
        );
        assert.equal(incoming.content, content);
        assertIdentity(incoming, target, author);
        const stored = await messageCopy(recipient, target, sent.guid, content);
        assert.equal(incoming.id, stored.id);
      } finally {
        offMessage();
        offError();
        socket.disconnect();
        sockets.delete(socket);
      }
    }
  });

  it("refuses an unrelated local user's history reads and voice tokens on owner and copy", async () => {
    for (const [instance, channel] of [
      [A, dmOnA],
      [B, dmOnB],
    ] as const) {
      const outsider = await register(instance);
      const { channels } = await outsider.api.channel.getPrivateChannels();
      assert.ok(!channels.some((entry) => entry.guid === channel.guid));
      await assert.rejects(outsider.api.message.getChannelMessages(channel.id), { code: "insufficient_permissions" });
      await assert.rejects(outsider.api.live.getLivekitToken(channel.id), { code: "insufficient_permissions" });
    }
  });

  it("shares a group across A, B and C and routes C's reply through its owner", async function () {
    if (!C) this.skip();
    this.timeout(180_000);
    const carol = await register(C);
    const carolOnA = await befriend(alice, carol);
    const { channel: groupOnA } = await alice.api.channel.createPrivateChannel({
      userGuids: [bobOnA.guid, carolOnA.guid],
    });
    const groupOnB = await channelCopy(bob, groupOnA.guid);
    const groupOnC = await channelCopy(carol, groupOnA.guid);
    const members = [alice.user.guid, bob.user.guid, carol.user.guid].sort();
    for (const group of [groupOnA, groupOnB, groupOnC]) {
      assert.equal(group.type, ChannelType.PRIVATE);
      assert.deepEqual(group.members?.map((member) => member.user.guid).sort(), members);
    }
    assert.equal(groupOnB.instance, A.domain);
    assert.equal(groupOnC.instance, A.domain);

    const { message: welcome } = await alice.api.message.sendMessage({
      channelId: groupOnA.id,
      content: "sdk group welcome",
    });
    for (const [session, channel] of [
      [bob, groupOnB],
      [carol, groupOnC],
    ] as const) {
      const message = await messageCopy(session, channel, welcome.guid, welcome.content);
      const author = channel.members!.find((member) => member.user.guid === alice.user.guid)!.user;
      assertIdentity(message, channel, author);
    }

    const { message: reply } = await carol.api.message.sendMessage({
      channelId: groupOnC.id,
      content: "sdk reply from C",
    });
    // named by C, where carol is, and stored under that name by A, which owns the group
    assert.ok(reply.guid.startsWith(`message:${C.domain}:`));
    assertIdentity(reply, groupOnC, carol.user);
    for (const [session, channel] of [
      [alice, groupOnA],
      [bob, groupOnB],
    ] as const) {
      const message = await messageCopy(session, channel, reply.guid, reply.content);
      const author = channel.members!.find((member) => member.user.guid === carol.user.guid)!.user;
      assertIdentity(message, channel, author);
    }
  });
});
