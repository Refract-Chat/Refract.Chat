import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import {
  FEDERATION_HEADERS,
  FEDERATION_PROTOCOL_VERSION,
  FEDERATION_WELL_KNOWN_PATH,
  FederationActivityType,
  IFederatedMessage,
  IFederatedServerSnapshot,
  IFederatedUser,
  IFederationActivity,
  IFederationActivityPayloads,
  IRefractWellKnown,
  serializePermissions,
} from "@refract-chat/sdk";

import database from "../../models";
import ConfigLibrary from "../../src/lib/config";
import { INSTANCE_DOMAIN } from "../../src/lib/const";
import FederationKeys from "../../src/federation/keys";
import FederationClient from "../../src/federation/client";
import { setPeerFetchForTests } from "../../src/federation/http";
import InstanceRegistry from "../../src/federation/registry";
import { setTransportForTests } from "../../src/federation/transport";
import { digestOf, signingString } from "../../src/federation/signing";
import { STANDARD_ROLES } from "../../src/lib/standardRoles";

export const LOCAL = INSTANCE_DOMAIN!;

/**
 * Another instance, played by the test: its own key, registered here as if
 * we had already read its well-known file, so nothing is fetched.
 */
export class FakeInstance {
  readonly privateKey;
  readonly publicKeyB64: string;
  row: any;

  constructor(readonly domain: string) {
    const pair = generateKeyPairSync("ed25519");
    this.privateKey = pair.privateKey;
    this.publicKeyB64 = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  }

  async register() {
    this.row = await database.Instance.create({
      baseUrl: this.domain,
      livekitServerUrl: `wss://livekit.${this.domain}`,
      publicKey: this.publicKeyB64,
      federationUrl: `https://${this.domain}/federation/v1`,
      lastFetchedAt: new Date(),
    });
    return this;
  }

  userGuid(id: string = randomUUID()) {
    return `user:${this.domain}:${id}`;
  }

  /** A new GUID of this type, as this instance would mint it. */
  guid(type: string) {
    return `${type}:${this.domain}:${randomUUID()}`;
  }

  user(username: string, guid = this.userGuid()): IFederatedUser {
    return {
      guid,
      username,
      displayName: null,
      avatarShape: null,
      avatar: null,
      statusMessage: null,
      updatedAt: new Date().toISOString(),
    };
  }

  activity<T extends FederationActivityType>(
    type: T,
    payload: IFederationActivityPayloads[T],
    actor: string | null = null,
  ): IFederationActivity<T> {
    return {
      id: `activity:${this.domain}:${randomUUID()}`,
      type,
      origin: this.domain,
      actor,
      createdAt: new Date().toISOString(),
      payload,
    } as IFederationActivity<T>;
  }

  /** Headers for a request from this instance; any part can be overridden to forge a bad one. */
  headers(
    method: string,
    path: string,
    body: string,
    overrides: Partial<{ instance: string; target: string; date: string; digest: string; actor: string | null }> = {},
  ) {
    const parts = {
      method,
      path,
      instance: overrides.instance ?? this.domain,
      target: overrides.target ?? LOCAL,
      date: overrides.date ?? new Date().toISOString(),
      digest: overrides.digest ?? digestOf(body),
      actor: overrides.actor ?? null,
    };
    const headers: Record<string, string> = {
      [FEDERATION_HEADERS.instance]: parts.instance,
      [FEDERATION_HEADERS.target]: parts.target,
      [FEDERATION_HEADERS.date]: parts.date,
      [FEDERATION_HEADERS.digest]: parts.digest,
      [FEDERATION_HEADERS.signature]: sign(null, Buffer.from(signingString(parts)), this.privateKey).toString("base64"),
    };
    if (parts.actor) headers[FEDERATION_HEADERS.actor] = parts.actor;
    return headers;
  }

  /** Send a signed request to the test server's federation API. */
  async send(
    origin: string,
    method: string,
    path: string,
    body?: unknown,
    overrides: Parameters<FakeInstance["headers"]>[3] = {},
  ) {
    const text = body === undefined ? "" : JSON.stringify(body);
    const fullPath = `/federation/v1${path}`;
    const res = await fetch(`${origin}${fullPath}`, {
      method,
      body: text || undefined,
      headers: { "content-type": "application/json", ...this.headers(method, fullPath, text, overrides) },
    });
    const json: any = await res.json().catch(() => null);
    return { res, json };
  }

  /** Deliver activities to our inbox, as this instance's outbox would. */
  deliver(origin: string, ...activities: IFederationActivity[]) {
    return this.send(origin, "POST", "/inbox", { activities });
  }
}

/** Switch federation on for a test, with a throwaway key; config resets before every test. */
export function enableFederation(changes: Parameters<typeof ConfigLibrary.setFederationConfigForTests>[0] = {}) {
  FederationKeys.resetForTests();
  ConfigLibrary.setFederationConfigForTests({
    enabled: true,
    privateKeyPath: join(mkdtempSync(join(tmpdir(), "refract-federation-")), "key.pem"),
    development: false,
    ...changes,
  });
}

/** The well-known file an instance at `domain` would publish with `publicKey`. */
export const wellKnown = (domain: string, publicKey: string): IRefractWellKnown => ({
  version: FEDERATION_PROTOCOL_VERSION,
  base_url: domain,
  federation_url: `https://${domain}/federation/v1`,
  livekit_url: `wss://livekit.${domain}`,
  public_key: publicKey,
});

/** Answer well-known fetches for other domains from `files`, counting them; anything else goes through. */
export function stubWellKnownFetches(files: Record<string, IRefractWellKnown>) {
  const fetched: string[] = [];
  setPeerFetchForTests((async (input: any, init?: any) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname !== FEDERATION_WELL_KNOWN_PATH || url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return fetch(input, init);
    }
    fetched.push(url.host);
    const file = files[url.host];
    if (!file) throw new Error("unreachable");
    return new Response(JSON.stringify(file), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  return { fetched, restore: () => setPeerFetchForTests(null) };
}

/** Everything sent to other instances' inboxes, and the answers given for direct requests. */
export function captureFederation(answer?: (domain: string, method: string, path: string, options: any) => any) {
  const delivered: { domain: string; activity: IFederationActivity }[] = [];
  const requests: { domain: string; method: string; path: string; options: any }[] = [];
  setTransportForTests({
    async deliver(domain, activities) {
      for (const activity of activities) delivered.push({ domain, activity });
    },
  });
  FederationClient.setRequesterForTests(async (domain, method, path, options) => {
    // the check before a friend request, conversation or message (assertDeliverable): their
    // instance allows it, unless a test answers it itself
    if (!answer && method === "GET" && /^\/users\/[^/?]+\?(search|message)=1$/.test(path)) return { success: true };
    requests.push({ domain, method, path, options });
    if (!answer) throw new Error(`unexpected request to ${domain} ${method} ${path}`);
    return answer(domain, method, path, options);
  });
  return { delivered, requests };
}

export function resetFederationStubs() {
  setTransportForTests(null);
  FederationClient.setRequesterForTests(null);
}

const remoteGuid = (type: string, domain = "remote.example") => `${type}:${domain}:${randomUUID()}`;

/**
 * A server remote.example owns, as its snapshot: the standard roles, a text
 * and a voice channel, `owner` from there and `local` (one of ours) in it.
 */
export function remoteServerSnapshot(
  owner: IFederatedUser,
  local: { guid: string; username: string },
  extra: Partial<IFederatedServerSnapshot> = {},
): IFederatedServerSnapshot {
  const roles = STANDARD_ROLES.map((role, position) => ({
    guid: remoteGuid("role"),
    name: role.name,
    color: role.color ?? null,
    position,
    systemKey: role.systemKey,
    serverPermissionMask: serializePermissions(role.serverPermissionMask),
    defaultChannelPermissionMask: serializePermissions(role.defaultChannelPermissionMask),
  }));
  const member = roles.find((role) => role.systemKey === "member")!;
  const ownerRole = roles.find((role) => role.systemKey === "owner")!;
  const serverGuid = remoteGuid("server");
  const category = { guid: remoteGuid("category"), name: "General", position: 0, isPrivate: false, overrides: [] };
  const channel = (name: string, type = "SERVER_TEXT") => ({
    guid: remoteGuid("channel"),
    serverGuid,
    categoryGuid: category.guid,
    type,
    name,
    description: null,
    position: 0,
    isPrivate: false,
    slowModeSeconds: 0,
    userLimit: 0,
    syncedWithCategory: false,
    createdByGuid: owner.guid,
    overrides: [],
    createdAt: new Date().toISOString(),
  });
  return {
    version: Date.now(),
    server: {
      guid: serverGuid,
      name: "Over There",
      description: null,
      color: null,
      ownerGuid: owner.guid,
      defaultRoleGuid: member.guid,
      icon: null,
      banner: null,
    },
    roles,
    categories: [category],
    channels: [channel("general"), channel("voice", "SERVER_VOICE")],
    members: [
      { userGuid: owner.guid, nickname: null, timeoutUntil: null, roleGuids: [ownerRole.guid] },
      { userGuid: local.guid, nickname: "Al", timeoutUntil: null, roleGuids: [member.guid] },
    ],
    users: [
      owner,
      {
        guid: local.guid,
        username: local.username,
        displayName: null,
        avatarShape: null,
        avatar: null,
        statusMessage: null,
        updatedAt: new Date().toISOString(),
      },
    ],
    ...extra,
  };
}

export function wireMessage(channelGuid: string, authorGuid: string, content: string): IFederatedMessage {
  const now = new Date().toISOString();
  return {
    guid: remoteGuid("message", channelGuid.split(":")[1]),
    channelGuid,
    authorGuid,
    content,
    replyToGuid: null,
    isEdited: false,
    isUrgent: false,
    mentionEveryone: false,
    mentionUserGuids: [],
    mentionDirectUserGuids: [],
    mentionRoleUserGuids: [],
    hiddenReason: null,
    attachments: [],
    createdAt: now,
    updatedAt: now,
  };
}
