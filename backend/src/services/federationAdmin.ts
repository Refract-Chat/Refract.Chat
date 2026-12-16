import { Op } from "sequelize";

import {
  ChannelType,
  IAdminFederatedInstance,
  IAdminFederationIssue,
  IAdminFederationResponse,
} from "@refract-chat/sdk";

import database from "../../models";
const { Instance, User, Server, Channel } = database;

import ConfigLibrary from "../lib/config";
import { INSTANCE_DOMAIN } from "../lib/const";
import { ApplicationError } from "../lib/applicationError";
import redisStorage from "../redis/redis";
import FederationKeys from "../federation/keys";
import FederationPolicy from "../federation/policy";
import FederationWipe from "../federation/wipe";
import Outbox from "../federation/outbox";
import type { IOutboxJob } from "../federation/queues";
import InstanceRegistry, { pendingWellKnown } from "../federation/registry";
import FederationAvailability from "../federation/availability";
import FederationDelivery from "../federation/delivery";
import FederationTrust, { HeldDecision } from "./federationTrust";

type Copies = IAdminFederatedInstance["copies"];

/** The most issues one instance's list shows, newest first; the rest are counted. */
const ISSUE_LIST_LIMIT = 200;

const toMs = (value: Date | string | null | undefined) => (value ? new Date(value).getTime() : null);

/** How many rows of a model each instance owns, from one grouped query. */
async function countByInstance(model: any, where: object = {}): Promise<Map<number, number>> {
  const rows: { instanceId: number; count: number }[] = await model.count({
    where: { ...where, instanceId: { [Op.ne]: null } },
    group: ["instanceId"],
  });
  return new Map(rows.map((row) => [Number(row.instanceId), Number(row.count)]));
}

/** What we hold that each instance owns: copies of its people, servers and conversations. */
async function copiesByInstance(): Promise<(instanceId: number) => Copies> {
  const [users, servers, conversations] = await Promise.all([
    countByInstance(User),
    countByInstance(Server),
    countByInstance(Channel, { serverId: null, type: ChannelType.PRIVATE }),
  ]);
  return (instanceId) => ({
    users: users.get(instanceId) ?? 0,
    servers: servers.get(instanceId) ?? 0,
    conversations: conversations.get(instanceId) ?? 0,
  });
}

/** Whether the config's lists let an instance in; the block list is named apart from the rest. */
function policyFor(domain: string): IAdminFederatedInstance["policy"] {
  if (ConfigLibrary.getFederationConfig().blockedInstances.includes(domain)) return "blocked";
  return FederationPolicy.isAllowed(domain) ? "allowed" : "not_allowed";
}

/**
 * The other instances this one knows, as an instance admin sees them, and the
 * decisions an admin makes about them. Lookups are by row id; the decisions
 * themselves are FederationTrust's, which the CLI uses too.
 */
export default class FederationAdminService {
  static async overview(): Promise<Omit<IAdminFederationResponse, "success">> {
    const enabled = FederationPolicy.isEnabled();
    const { approvalRequired, allowedInstances, blockedInstances } = ConfigLibrary.getFederationConfig();
    const [rows, copies, setAside] = await Promise.all([
      Instance.findAll({ order: [["baseUrl", "ASC"]] }),
      copiesByInstance(),
      redisStorage.federation.setAsideCount(),
    ]);
    return {
      enabled,
      domain: INSTANCE_DOMAIN ?? null,
      // our key only exists once federation is on
      keyFingerprint: enabled ? FederationKeys.fingerprint(FederationKeys.publicKey()) : null,
      approvalRequired,
      allowedInstances,
      blockedInstances,
      setAside,
      instances: await Promise.all(rows.map((row: any) => this.describe(row, copies(row.id)))),
    };
  }

  static async describe(row: any, copies: Copies): Promise<IAdminFederatedInstance> {
    const domain: string = row.baseUrl;
    const pending = pendingWellKnown(row);
    const [held, undelivered, issues] = await Promise.all([
      redisStorage.federation.heldCount(domain),
      redisStorage.federation.parkedCount(domain),
      redisStorage.federation.countIssues(domain),
    ]);
    return {
      id: row.id,
      domain,
      policy: policyFor(domain),
      trust: row.trust,
      status: row.status === "unavailable" ? "unavailable" : "available",
      unavailableSince: toMs(row.unavailableSince),
      lastSeenAt: toMs(row.lastSeenAt),
      lastErrorAt: toMs(row.lastErrorAt),
      keyFingerprint: row.publicKey ? FederationKeys.fingerprint(row.publicKey) : null,
      keyPinnedAt: toMs(row.keyPinnedAt),
      pendingKey: pending
        ? { fingerprint: FederationKeys.fingerprint(pending.public_key), seenAt: toMs(row.pendingKeySeenAt) }
        : null,
      showsRefusedKey: !!row.rejectedPublicKey,
      held,
      undelivered,
      issues,
      copies,
    };
  }

  static async getInstance(instanceId: number): Promise<IAdminFederatedInstance> {
    const row = await this.row(instanceId);
    return this.describe(row, (await copiesByInstance())(row.id));
  }

  static async approve(instanceId: number, held: HeldDecision) {
    await FederationTrust.approve((await this.row(instanceId)).baseUrl, held);
    return this.getInstance(instanceId);
  }

  static async reject(instanceId: number) {
    await FederationTrust.reject((await this.row(instanceId)).baseUrl);
    return this.getInstance(instanceId);
  }

  static async acceptKey(instanceId: number, held: HeldDecision) {
    await FederationTrust.acceptKey((await this.row(instanceId)).baseUrl, held);
    return this.getInstance(instanceId);
  }

  static async rejectKey(instanceId: number) {
    await FederationTrust.rejectKey((await this.row(instanceId)).baseUrl);
    return this.getInstance(instanceId);
  }

  /**
   * Read an instance's well-known file now, unthrottled: an admin asked. A
   * new key in it is set aside as usual. Reachable, it is available again and
   * gets what was parked for it; unreachable, it is marked unavailable.
   */
  static async check(instanceId: number) {
    const row = await this.row(instanceId);
    await FederationAvailability.probe(row);
    // and whether it has approved us since holding what we sent
    await FederationAvailability.probeHeld();
    return this.getInstance(instanceId);
  }

  /** What was sent to an instance and has a problem, newest first, and how many there are. */
  static async issues(instanceId: number): Promise<{ issues: IAdminFederationIssue[]; total: number }> {
    const issues = await redisStorage.federation.listIssues((await this.row(instanceId)).baseUrl);
    issues.sort((a, b) => b.lastAt - a.lastAt);
    return {
      issues: issues.slice(0, ISSUE_LIST_LIMIT).map(({ job: _job, subject, nextAt, ...issue }) => ({
        ...issue,
        kind: subject?.kind ?? null,
        subjectId: subject?.id ?? null,
        channelId: subject?.channelId ?? null,
        userId: subject?.userId ?? null,
        nextAt: nextAt ?? null,
      })),
      total: issues.length,
    };
  }

  /** What has a problem at an instance: those named by `keys`, or all of them. */
  private static async issuesAt(instanceId: number, keys?: string[]) {
    const domain: string = (await this.row(instanceId)).baseUrl;
    const issues = await redisStorage.federation.listIssues(domain);
    return { domain, issues: keys ? issues.filter((issue) => keys.includes(issue.key)) : issues };
  }

  /** Send again what has a problem at an instance. Each stays until its delivery works; a failure updates it. */
  static async retryIssues(instanceId: number, keys?: string[]): Promise<number> {
    const { issues } = await this.issuesAt(instanceId, keys);
    await Outbox.resend(issues.map((issue) => issue.job as IOutboxJob));
    return issues.length;
  }

  /** Forget problems at an instance without sending again. */
  static async dismissIssues(instanceId: number, keys?: string[]): Promise<number> {
    const { domain, issues } = await this.issuesAt(instanceId, keys);
    await FederationDelivery.resolve(domain, issues, "dismissed");
    return issues.length;
  }

  /** Forget an instance and everything held about it, so it can federate again from scratch. */
  static async wipe(instanceId: number) {
    return FederationWipe.wipe((await this.row(instanceId)).baseUrl);
  }

  private static async row(instanceId: number) {
    const row = await Instance.findByPk(instanceId);
    if (!row) throw new ApplicationError("not_found", "This instance has never been in touch.", 404);
    return row;
  }
}
