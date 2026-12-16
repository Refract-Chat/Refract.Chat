import {
  FederationDeliveryKind,
  FederationDeliveryState,
  IAdminFederationIssueState,
  IErrorCode,
  IFederationDeliveryUpdate,
  SocketEventType,
} from "@refract-chat/sdk";

import database from "../../models";
const { Instance } = database;

import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";
import type { IDeliveryIssue } from "../redis/federation";
import FederationPolicy from "./policy";

/** Problems with nobody to tell (snapshots and the like) are dropped after this long. */
const UNTOLD_ISSUE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** One delivery to one instance, as the outbox describes it. */
export interface IDelivery {
  domain: string;
  /** names it among that instance's deliveries: its activity id, or the snapshot it builds */
  key: string;
  activityType: string;
  /** what a person here did, to tell them what became of it */
  subject?: IDeliveryIssue["subject"];
  /** the outbox's own job, kept to send again */
  job: object;
}

/** What became of a delivery, short of arriving. */
export interface IDeliveryProblem {
  state: IAdminFederationIssueState;
  code: IErrorCode;
  message: string;
  /** when a retrying delivery is tried next */
  nextAt?: Date;
}

/**
 * Whether what was sent to other instances arrived, all of it in Redis, kept as
 * long as what waits for an instance is: this is about first delivery, and
 * copies catch up with their owners on their own after that.
 *
 * The person who sent something (a friend request, a message) sees where its
 * first delivery stands at each instance: told live, and loaded with the item.
 * Nothing is kept for what never goes to another instance.
 *
 * Admins see why: a delivery that has trouble gets an issue at that instance,
 * kept up to date as it is retried, waits or fails, holding the job to send
 * again, and removed when it finally arrives.
 */
export default class FederationDelivery {
  /** It is on its way: whoever sent it sees so until the instance answers. */
  static async pending(delivery: IDelivery): Promise<void> {
    await this.record(delivery.subject, delivery.domain, "pending");
  }

  /** It didn't arrive, or not yet: kept for admins, and the sender sees where it stands. */
  static async problem(delivery: IDelivery, problem: IDeliveryProblem): Promise<void> {
    const now = Date.now();
    const existing = await redisStorage.federation.getIssue(delivery.domain, delivery.key);
    await redisStorage.federation.setIssue(delivery.domain, {
      key: delivery.key,
      activityType: delivery.activityType,
      ...(delivery.subject ? { subject: delivery.subject } : {}),
      state: problem.state,
      code: problem.code,
      message: problem.message.slice(0, 512),
      attempts: (existing?.attempts ?? 0) + 1,
      firstAt: existing?.firstAt ?? now,
      lastAt: now,
      ...(problem.nextAt ? { nextAt: problem.nextAt.getTime() } : {}),
      job: delivery.job,
    });
    await this.record(delivery.subject, delivery.domain, problem.state);
  }

  /** It arrived: the sender sees so, and any trouble it had is over. */
  static async arrived(delivery: IDelivery): Promise<void> {
    await this.record(delivery.subject, delivery.domain, "delivered");
    await redisStorage.federation.removeIssues(delivery.domain, [delivery.key]);
  }

  /**
   * Taken at once by the instance that owns where it was sent, as a message to
   * another instance's channel is: what the item carries for its sender.
   */
  static async taken(subject: NonNullable<IDelivery["subject"]>, domain: string): Promise<IFederationDeliveryUpdate[]> {
    const update = await this.record(subject, domain, "delivered");
    return update ? [update] : [];
  }

  /** These items with `delivery` set on those that went to another instance, of those the viewer may see it on. */
  static async attach<T extends { id: number }>(
    kind: FederationDeliveryKind,
    items: T[],
    shown: (item: T) => boolean = () => true,
  ): Promise<(T & { delivery?: IFederationDeliveryUpdate[] })[]> {
    if (!FederationPolicy.isEnabled() || !items.length) return items;
    const found = await redisStorage.federation.getDeliveries(
      kind,
      items.filter(shown).map((item) => item.id),
    );
    if (!found.size) return items;
    return items.map((item) => {
      const byDomain = found.get(item.id);
      if (!byDomain) return item;
      const delivery = Object.entries(byDomain).map(([domain, entry]) => ({ kind, id: item.id, domain, ...entry }));
      return { ...item, delivery };
    });
  }

  /**
   * These problems at one instance are settled: an admin dismissed them (the
   * sender no longer sees them), or a check found they arrived.
   */
  static async resolve(domain: string, issues: IDeliveryIssue[], state: "delivered" | "dismissed"): Promise<void> {
    await redisStorage.federation.removeIssues(
      domain,
      issues.map((issue) => issue.key),
    );
    for (const { subject } of issues) {
      if (!subject) continue;
      if (state === "delivered") await this.record(subject, domain, "delivered");
      else await redisStorage.federation.removeDelivery(subject.kind, subject.id, domain);
    }
  }

  /** Daily: problems with nobody to tell, kept for admins for a month. */
  static async prune(): Promise<number> {
    const before = Date.now() - UNTOLD_ISSUE_RETENTION_MS;
    let pruned = 0;
    for (const { baseUrl } of await Instance.findAll({ attributes: ["baseUrl"] })) {
      const old = (await redisStorage.federation.listIssues(baseUrl)).filter(
        (issue) => !issue.subject && issue.lastAt < before,
      );
      pruned += await redisStorage.federation.removeIssues(
        baseUrl,
        old.map((issue) => issue.key),
      );
    }
    return pruned;
  }

  /**
   * Keep where it stands at one instance, and tell whoever sent it. Never fails
   * the delivery (that would send it again); answers what was kept.
   */
  private static async record(
    subject: IDelivery["subject"],
    domain: string,
    state: FederationDeliveryState,
  ): Promise<IFederationDeliveryUpdate | null> {
    if (!subject) return null;
    const at = Date.now();
    const update: IFederationDeliveryUpdate = {
      kind: subject.kind,
      id: subject.id,
      ...(subject.channelId ? { channelId: subject.channelId } : {}),
      domain,
      state,
      at,
    };
    try {
      await redisStorage.federation.setDelivery(subject.kind, subject.id, domain, { state, at });
      // required here: the socket service reaches most of the backend, which reaches back here
      const SocketService = require("../services/socket").default as typeof import("../services/socket").default;
      await SocketService.emitToUser(subject.userId, SocketEventType.FEDERATION_DELIVERY_UPDATED, update);
      return update;
    } catch (error: any) {
      appLogger.warn("[federation] could not record a delivery", { error: error?.message });
      return null;
    }
  }
}
