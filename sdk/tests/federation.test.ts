import assert from "node:assert/strict";
import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, it } from "mocha";
import { RESTClient } from "../src/client.js";
import { ServerEndpoint } from "../src/endpoints/server.js";
import { LiveEndpoint } from "../src/endpoints/live.js";
import type {
  IChannel,
  IServer,
  IUserSimple,
  IInviteLinkPreviewResponse,
  IJoinInviteLinkResponse,
  IFederatedMediaRef,
  IFederatedMessage,
  IFederatedServerSnapshot,
  IFederatedPrivateChannelSnapshot,
  IFederationUserResponse,
  IFederationInvitePreview,
  IFederationServerResponse,
  IFederationPrivateChannelResponse,
  IFederationMessagesResponse,
  IFederationMessageResponse,
  IFederationVoiceTokenResponse,
  IMessage,
  IQueuedMessage,
  IFederationDeliveryUpdate,
} from "../src/types/index.js";
import { federationDeliveryLook, federationDeliveryMark } from "../src/federationDelivery.js";
import {
  foldQueuedMessages,
  isQueuedRowOf,
  queuedMessageRow,
  withQueuedMessage,
  withQueuedMessageUpdate,
  type QueuedRow,
} from "../src/queuedMessages.js";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const remoteUser = {
  id: 42,
  guid: "user:remote.example:d479de4c-ad01-413e-bf47-5d85cfdb0ceb",
  username: "Alice@remote.example",
  instance: "remote.example",
  icon: null,
  banner: null,
  createdAt: "2026-10-04T00:00:00.000Z",
  updatedAt: "2026-10-04T00:00:00.000Z",
} satisfies IUserSimple;

const preview = {
  success: true,
  invite: {
    code: "remote-code",
    server: { id: 7, name: "Remote server", description: null, icon: null, banner: null, memberCount: 2 },
    inviter: remoteUser,
    expiresAt: null,
    isMember: false,
  },
} satisfies IInviteLinkPreviewResponse;

describe("sdk federation contracts", () => {
  const originalAdapter = axios.defaults.adapter;
  let requests: InternalAxiosRequestConfig[];
  let response: unknown;
  let status: number;
  let client: RESTClient;
  let servers: ServerEndpoint;

  beforeEach(() => {
    requests = [];
    response = preview;
    status = 200;
    axios.defaults.adapter = async (config) => {
      requests.push(config);
      const result = { data: response, status, statusText: String(status), headers: {}, config };
      if (status >= 400) throw new AxiosError("request rejected", "ERR_BAD_RESPONSE", config, undefined, result);
      return result;
    };
    client = new RESTClient("https://home.example/api/v1");
    client.setToken("synthetic-home-session");
    servers = new ServerEndpoint(client);
  });

  afterEach(() => {
    axios.defaults.adapter = originalAdapter;
  });

  for (const instance of ["remote.example", "localhost:8878", "https://Remote.Example:8878/invite/a?x=1&y=2#join"]) {
    it(`forwards an invite preview through the home instance for ${instance}`, async () => {
      const result = await servers.getInviteLink("a/b ?#%&", instance);
      assert.deepEqual(result, preview);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].method, "get");
      assert.equal(requests[0].baseURL, "https://home.example/api/v1");
      assert.equal(
        requests[0].url,
        `/server/invite-links/a%2Fb%20%3F%23%25%26?instance=${encodeURIComponent(instance)}`,
      );
      assert.equal(requests[0].headers.Authorization, "Bearer synthetic-home-session");
      assert.equal(requests[0].data, undefined);
    });

    it(`forwards an invite join with an unchanged instance body for ${instance}`, async () => {
      response = { success: true, serverId: 7, alreadyMember: false } satisfies IJoinInviteLinkResponse;
      const result = await servers.joinWithInviteLink("a/b ?#%&", instance);
      assert.deepEqual(result, response);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].method, "post");
      assert.equal(requests[0].baseURL, "https://home.example/api/v1");
      assert.equal(requests[0].url, "/server/invite-links/a%2Fb%20%3F%23%25%26/join");
      assert.deepEqual(JSON.parse(requests[0].data), { instance });
      assert.equal(requests[0].headers.Authorization, "Bearer synthetic-home-session");
    });
  }

  for (const instance of [undefined, null, ""]) {
    it(`keeps local invite requests local when the instance is ${String(instance)}`, async () => {
      await servers.getInviteLink("local", instance);
      response = { success: true, serverId: 7, alreadyMember: true } satisfies IJoinInviteLinkResponse;
      assert.deepEqual(await servers.joinWithInviteLink("local", instance), response);
      assert.deepEqual(
        requests.map((request) => [request.method, request.url]),
        [
          ["get", "/server/invite-links/local"],
          ["post", "/server/invite-links/local/join"],
        ],
      );
      assert.deepEqual(JSON.parse(requests[1].data), {});
    });
  }

  it("preserves remote ownership markers and local numeric ids in client responses", async () => {
    const server = {
      id: 7,
      instance: "remote.example",
      guid: "server:remote.example:d479de4c-ad01-413e-bf47-5d85cfdb0ceb",
    } satisfies Pick<IServer, "id" | "instance" | "guid">;
    const channel = {
      id: 8,
      instance: "remote.example",
      guid: "channel:remote.example:d479de4c-ad01-413e-bf47-5d85cfdb0ceb",
    } satisfies Pick<IChannel, "id" | "instance" | "guid">;
    response = { success: true, servers: [server] };
    assert.deepEqual((await servers.getUserServers()).servers, [server]);
    response = { success: true, channels: [channel], categories: [] };
    assert.deepEqual((await servers.getServerChannels(7)).channels, [channel]);
    assert.deepEqual(
      requests.map((request) => request.url),
      ["/server/list", "/channel/server/7"],
    );
  });

  it("preserves nullable invite details and an existing membership", async () => {
    response = {
      ...preview,
      invite: { ...preview.invite, inviter: null, isMember: true },
    } satisfies IInviteLinkPreviewResponse;
    assert.deepEqual(await servers.getInviteLink("remote-code", "remote.example"), response);
  });

  for (const encryptionKey of [undefined, "synthetic-room-key"]) {
    it(`preserves the owner's voice response with encryption ${encryptionKey ? "enabled" : "omitted"}`, async () => {
      const token = {
        participantToken: "synthetic-participant-token",
        serverUrl: "wss://livekit.remote.example",
        roomName: "channel:remote.example:d479de4c-ad01-413e-bf47-5d85cfdb0ceb",
        ...(encryptionKey === undefined ? {} : { encryptionKey }),
      } satisfies IFederationVoiceTokenResponse;
      response = { success: true, ...token };
      const result = await new LiveEndpoint(client).getLivekitToken(8);
      assert.deepEqual(result, response);
      assert.equal(Object.hasOwn(result, "encryptionKey"), encryptionKey !== undefined);
      assert.equal(requests[0].url, "/livekit/token/8");
      assert.equal(requests[0].baseURL, "https://home.example/api/v1");
    });
  }

  for (const [httpStatus, code] of [
    [404, "federation_disabled"],
    [403, "federation_instance_blocked"],
    [502, "federation_instance_unreachable"],
    [401, "federation_signature_invalid"],
    [409, "remote_object_readonly"],
  ] as const) {
    it(`preserves ${code} errors for both invite operations`, async () => {
      const error = { code, message: `Remote explanation: ${code}` };
      response = { success: false, error };
      status = httpStatus;
      for (const operation of [
        () => servers.getInviteLink("remote-code", "remote.example"),
        () => servers.joinWithInviteLink("remote-code", "remote.example"),
      ]) {
        await assert.rejects(operation, (actual: unknown) => {
          assert.deepEqual(actual, error);
          return true;
        });
      }
      assert.equal(requests.length, 2);
    });
  }

  it("keeps wire response contracts guid-based and distinct from client response envelopes", () => {
    const contracts = [
      true satisfies Equal<keyof IFederationUserResponse, "user">,
      true satisfies Equal<keyof IFederationServerResponse, "snapshot" | "messages">,
      true satisfies Equal<IFederationServerResponse["snapshot"], IFederatedServerSnapshot>,
      true satisfies Equal<keyof IFederationPrivateChannelResponse, "snapshot" | "messages">,
      true satisfies Equal<IFederationPrivateChannelResponse["snapshot"], IFederatedPrivateChannelSnapshot>,
      true satisfies Equal<IFederationServerResponse["messages"], IFederatedMessage[]>,
      true satisfies Equal<IFederationPrivateChannelResponse["messages"], IFederatedMessage[]>,
      true satisfies Equal<keyof IFederationMessagesResponse, "messages" | "users">,
      true satisfies Equal<IFederationMessagesResponse["messages"], IFederatedMessage[]>,
      true satisfies Equal<IFederationMessagesResponse["users"][number], IFederationUserResponse["user"]>,
      true satisfies Equal<IFederationMessageResponse, { message: IFederatedMessage }>,
      true satisfies Equal<
        keyof IFederationInvitePreview["server"],
        "guid" | "name" | "description" | "icon" | "banner" | "memberCount"
      >,
      // optional: an instance from before previews carried pictures leaves them out
      true satisfies Equal<
        IFederationInvitePreview["server"]["icon" | "banner"],
        IFederatedMediaRef | null | undefined
      >,
      true satisfies Equal<IFederatedMessage["guid" | "channelGuid"], string>,
      true satisfies Equal<IFederatedMessage["authorGuid"], string | null>,
      true satisfies Equal<IFederatedMessage["replyToGuid"], string | null>,
      true satisfies Equal<
        IFederatedMessage["mentionUserGuids" | "mentionDirectUserGuids" | "mentionRoleUserGuids"],
        string[]
      >,
      true satisfies Equal<IUserSimple["instance"], string | null | undefined>,
      true satisfies Equal<IServer["instance"], string | null | undefined>,
      true satisfies Equal<IChannel["instance"], string | null | undefined>,
    ];
    assert.ok(contracts.every(Boolean));
  });
});

describe("rows for messages held for an instance that can't be reached", () => {
  const held = (guid: string, more: Partial<IQueuedMessage> = {}): IQueuedMessage => ({
    guid,
    nonce: `nonce-${guid}`,
    channelId: 5,
    content: `held ${guid}`,
    replyToMessageId: null,
    isUrgent: false,
    mediaIds: [],
    domain: "remote.example",
    state: "queued",
    queuedAt: 1000,
    expiresAt: 5000,
    ...more,
  });
  const stored = (id: number, guid: string) => ({ id, guid, channelId: 5, createdBy: 7, content: guid }) as IMessage;
  /** a row still on its way to the person's own server: it knows only its nonce */
  const sending = (id: number, nonce: string) =>
    ({ id, guid: `pending-${id}`, channelId: 5, createdBy: 7, content: "", isPending: true, nonce }) as IMessage;
  let nextId = -1;
  // keeps the id of the row it replaces, as a client must for the list not to jump
  const row: QueuedRow = (queued, existing) => queuedMessageRow(queued, existing?.id ?? nextId--, 7);
  const ids = (items: IMessage[]) => items.map((item) => item.id);

  beforeEach(() => {
    nextId = -1;
  });

  it("says of a held message what the client needs to draw it and to find it again", () => {
    const waiting = queuedMessageRow(held("a"), -3, 7);
    assert.deepEqual(
      [waiting.id, waiting.guid, waiting.nonce, waiting.isPending, waiting.isFailed, waiting.createdAt],
      [-3, "a", "nonce-a", true, false, 1000],
    );
    const failed = queuedMessageRow(held("a", { state: "failed", nonce: null }), -3, 7);
    assert.deepEqual([failed.isPending, failed.isFailed, failed.nonce], [false, true, undefined]);
    assert.equal(failed.queued?.state, "failed");
  });

  it("finds a row by the name it will have, or by its nonce before the server has answered", () => {
    assert.equal(isQueuedRowOf(queuedMessageRow(held("a"), -1, 7), held("a")), true);
    assert.equal(isQueuedRowOf(sending(-2, "nonce-a"), held("a")), true);
    assert.equal(isQueuedRowOf(sending(-2, "another"), held("a")), false);
    // never a stored message, whatever it is called
    assert.equal(isQueuedRowOf(stored(9, "a"), held("a")), false);
    assert.equal(isQueuedRowOf(sending(-2, "x"), held("a", { nonce: null })), false);
  });

  it("turns the row that sent a message into its held row, keeping the row's place", () => {
    const items = [stored(1, "one"), sending(-4, "nonce-a")];
    const next = withQueuedMessage(items, held("a"), row, -4);
    assert.deepEqual(ids(next), [1, -4]);
    assert.equal(next[1].queued?.guid, "a");
    // held on another device: there is no row yet, so one is made
    assert.deepEqual(ids(withQueuedMessage([stored(1, "one")], held("b"), row)), [1, -1]);
  });

  it("drops the row instead when the message has been sent meanwhile and is there as itself", () => {
    const items = [stored(8, "a"), sending(-4, "nonce-a")];
    assert.deepEqual(ids(withQueuedMessage(items, held("a"), row, -4)), [8]);
  });

  it("brings a list in line with what the instance holds: a row each, and none for what it no longer does", () => {
    const items = [
      stored(1, "one"),
      queuedMessageRow(held("gone"), -2, 7),
      queuedMessageRow(held("kept"), -3, 7),
      sending(-4, "nonce-asked"),
      sending(-5, "unrelated"),
    ];
    const next = foldQueuedMessages(items, [held("kept", { state: "failed" }), held("asked"), held("elsewhere")], row);
    // "gone" was sent or discarded while we weren't told; "asked" is still the row that asked for it;
    // "elsewhere" was written on another device
    assert.deepEqual(ids(next), [1, -3, -4, -5, -1]);
    assert.equal(next[1].isFailed, true);
    assert.equal(next[2].queued, undefined);
    assert.equal(next[4].guid, "elsewhere");
  });

  it("leaves out a held message that is in the page as itself, and changes nothing when nothing is held", () => {
    const items = [stored(1, "one"), stored(2, "sent")];
    assert.deepEqual(ids(foldQueuedMessages(items, [held("sent")], row)), [1, 2]);
    assert.equal(foldQueuedMessages(items, undefined, row), items);
    assert.equal(foldQueuedMessages(items, [], row), items);
  });

  it("applies what the instance says became of a held message", () => {
    const waiting = queuedMessageRow(held("a"), -2, 7);
    const items = [stored(1, "one"), waiting];
    const update = { guid: "a", nonce: "nonce-a", channelId: 5 };

    const failed = withQueuedMessageUpdate(
      items,
      { ...update, state: "failed", queued: held("a", { state: "failed", message: "no" }) },
      row,
    );
    assert.deepEqual([ids(failed), failed[1].isFailed, failed[1].queued?.message], [[1, -2], true, "no"]);

    // sent: the message it became takes the row's place
    const sent = withQueuedMessageUpdate(items, { ...update, state: "sent", message: stored(9, "a") }, row);
    assert.deepEqual(ids(sent), [1, 9]);
    // unless the channel's own event about it got there first
    const already = withQueuedMessageUpdate(
      [...items, stored(9, "a")],
      { ...update, state: "sent", message: stored(9, "a") },
      row,
    );
    assert.deepEqual(ids(already), [1, 9]);
    // and a row still waiting on its request is found by its nonce
    const early = withQueuedMessageUpdate(
      [stored(1, "one"), sending(-6, "nonce-a")],
      { ...update, state: "sent", message: stored(9, "a") },
      row,
    );
    assert.deepEqual(ids(early), [1, 9]);

    assert.deepEqual(ids(withQueuedMessageUpdate(items, { ...update, state: "discarded" }, row)), [1]);
    // nothing of it here: nothing changes
    assert.equal(withQueuedMessageUpdate([stored(1, "one")], { ...update, state: "discarded" }, row).length, 1);
  });
});

describe("where something sent to other instances stands", () => {
  const word = (domain: string, state: IFederationDeliveryUpdate["state"], at: number): IFederationDeliveryUpdate => ({
    kind: "message",
    id: 7,
    domain,
    state,
    at,
  });

  it("shows its sender only that it is on its way, taken, or not", () => {
    assert.deepEqual(
      (["pending", "retrying", "unavailable", "held", "delivered", "failed"] as const).map(federationDeliveryLook),
      ["sending", "sending", "sending", "sending", "delivered", "failed"],
    );
  });

  it("has no mark for what went to no other instance", () => {
    assert.equal(federationDeliveryMark(undefined, undefined), null);
    assert.equal(federationDeliveryMark([], {}), null);
  });

  it("shows the worst of several instances, with where it stands at each", () => {
    const loaded = [word("one.example", "delivered", 1), word("two.example", "pending", 1)];
    assert.deepEqual(federationDeliveryMark(loaded, undefined), {
      look: "sending",
      label: "Sending",
      instances: loaded,
    });
    const refused = word("two.example", "failed", 2);
    assert.deepEqual(federationDeliveryMark(loaded, { "two.example": refused }), {
      look: "failed",
      label: "Not delivered",
      instances: [loaded[0], refused],
    });
    const taken = word("two.example", "delivered", 2);
    assert.deepEqual(federationDeliveryMark(loaded, { "two.example": taken }), {
      look: "delivered",
      label: "Delivered",
      instances: [loaded[0], taken],
    });
  });

  it("takes the latest word of an instance, whether it came with the page or over the socket", () => {
    const loaded = [word("one.example", "delivered", 5)];
    // heard before the page was read: the page knows better
    const earlier = { "one.example": word("one.example", "retrying", 3) };
    assert.equal(federationDeliveryMark(loaded, earlier)?.look, "delivered");
    const later = { "one.example": word("one.example", "failed", 6) };
    assert.equal(federationDeliveryMark(loaded, later)?.look, "failed");
    // an instance the page said nothing of
    assert.equal(federationDeliveryMark(undefined, later)?.look, "failed");
  });

  it("says of a message its own instance still holds that it waits, or was given up on", () => {
    assert.deepEqual(federationDeliveryMark(undefined, undefined, { state: "queued" }), {
      look: "sending",
      label: "Waiting to send",
      instances: [],
    });
    assert.deepEqual(federationDeliveryMark([word("one.example", "delivered", 1)], undefined, { state: "failed" }), {
      look: "failed",
      label: "Not sent",
      instances: [],
    });
  });
});
