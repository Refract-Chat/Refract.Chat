import {
  FEDERATION_EPHEMERAL_MAX_AGE_MS,
  FederationActivityType,
  IFederationActivity,
  IFederationInboxResponse,
  IFederationInboxResult,
  isEphemeralFederationActivity,
} from "@refract-chat/sdk";

import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";
import FederationPolicy from "./policy";
import FederationQueues, { IInboxJob, IInboxTiming, LANES, laneOf } from "./queues";
import InstanceRegistry from "./registry";
import { SchemaError, checkActivity } from "./schema";

/** An ephemeral activity's id is remembered this long: it is refused as stale well before then. */
const EPHEMERAL_CLAIM_SECONDS = 10 * 60;
/** How far ahead of our clock an ephemeral activity may be dated. Signed requests already allow 5 minutes. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * An ephemeral activity still worth applying.
 *
 * With the `timing` of the delivery that brought it, its age is how long it waited at its sender
 * (made, then signed for sending: both by the sender's clock) plus how long it has waited here
 * (taken, then looked at: both by ours). One clock is never read against the other. Signed
 * requests allow instances to be five minutes apart, and an activity is stale after thirty
 * seconds: measured across the two, a sender whose clock was half a minute behind ours had every
 * roster, typing and presence update it sent refused as stale, with everything else working.
 * One dated after the delivery that carries it is refused: its sender made it before sending it.
 *
 * Without it (a job queued before timings were kept), the two clocks are all there is to go by:
 * neither older than it may be, nor dated far ahead of us.
 */
export function isFresh(activity: IFederationActivity, now = Date.now(), timing?: IInboxTiming): boolean {
  if (!isEphemeralFederationActivity(activity.type)) return true;
  const createdAt = Date.parse(activity.createdAt);
  if (timing && Number.isFinite(timing.sentAt) && Number.isFinite(timing.receivedAt)) {
    const waitedThere = timing.sentAt - createdAt;
    const waitedHere = Math.max(0, now - timing.receivedAt);
    // both of the sender's times are to the millisecond, so a second covers any rounding between them
    return waitedThere >= -1000 && Math.max(0, waitedThere) + waitedHere <= FEDERATION_EPHEMERAL_MAX_AGE_MS;
  }
  const age = now - createdAt;
  return age <= FEDERATION_EPHEMERAL_MAX_AGE_MS && age >= -CLOCK_SKEW_MS;
}

export type InboxHandler = (activity: IFederationActivity, instance: any) => Promise<void>;

/** The id an activity names, for answering about one that failed its checks. */
function idOf(value: unknown): string {
  const id = (value as any)?.id;
  return typeof id === "string" ? id.slice(0, 200) : "";
}

/**
 * An activity that can never be applied, for a reason only stored data shows:
 * about a copy held for another instance, or naming what doesn't exist here.
 * Logged and dropped rather than retried.
 */
export class InboxRejection extends Error {}

/**
 * Events other instances sent us. The request carrying them has been verified
 * by then; here each is checked against its schema, de-duplicated and queued,
 * and later handed to the handler for its type.
 */
export default class Inbox {
  /**
   * Take a delivery from a verified instance. Anything malformed, or naming
   * things its sender may not, is dropped here before it costs more: only
   * well-formed activities we haven't seen reach the queue.
   */
  static async receive(
    origin: string,
    activities: unknown[],
    delivery: { sentAt?: number } = {},
  ): Promise<IFederationInboxResponse> {
    const local = FederationPolicy.localDomain();
    // `sentAt` is the signed date of the request: its sender's clock, already within what signing allows of ours
    const receivedAt = Date.now();
    const timing =
      typeof delivery.sentAt === "number" && Number.isFinite(delivery.sentAt)
        ? { sentAt: delivery.sentAt, receivedAt }
        : undefined;
    const reasons: string[] = [];
    const results: IFederationInboxResult[] = [];
    let accepted = 0;
    for (const value of activities) {
      let activity: IFederationActivity;
      try {
        activity = checkActivity(origin, local, value);
      } catch (error) {
        if (!(error instanceof SchemaError)) throw error;
        reasons.push(error.message);
        results.push({ id: idOf(value), status: "rejected", reason: error.message });
        continue;
      }
      // what is happening now, told too late, is acknowledged and ignored
      if (!isFresh(activity, receivedAt, timing)) {
        results.push({ id: activity.id, status: "ignored", reason: "stale" });
        continue;
      }
      const lane = laneOf(activity.type);
      const policy = LANES[lane];
      // a retry of something already taken is fine: it is acknowledged and ignored
      const claimed = policy.ephemeral
        ? await redisStorage.federation.claimActivity(activity.id, EPHEMERAL_CLAIM_SECONDS)
        : await redisStorage.federation.claimActivity(activity.id);
      if (!claimed) {
        results.push({ id: activity.id, status: "ignored", reason: "already received" });
        continue;
      }
      const job: IInboxJob = { origin, activity, ...(timing ? { timing } : {}) };
      try {
        if (FederationQueues.inline) await this.process(job);
        else
          await FederationQueues.inbox(lane)
            .createJob(job)
            .retries(policy.inboxRetries)
            .backoff("exponential", policy.backoffMs)
            .save();
        accepted++;
        results.push({ id: activity.id, status: "queued" });
      } catch (error) {
        // not taken after all, so the sender's retry is processed
        await redisStorage.federation.releaseActivity(activity.id);
        throw error;
      }
    }
    if (reasons.length) {
      appLogger.warn("[federation] refused activities", {
        origin,
        count: reasons.length,
        reasons: reasons.slice(0, 5),
      });
    }
    return { accepted, rejected: reasons.length, results };
  }

  /**
   * Keep a delivery from an instance waiting for an admin, or signed with a
   * key waiting for one. Checked as any other, so only what could be applied
   * is kept, until the admin lets it through or throws it away. Ephemeral
   * activities would be stale by then, so they are dropped.
   */
  static async hold(origin: string, activities: unknown[]): Promise<IFederationInboxResponse> {
    const local = FederationPolicy.localDomain();
    const held: IFederationActivity[] = [];
    const results: IFederationInboxResult[] = [];
    let rejected = 0;
    for (const value of activities) {
      try {
        const activity = checkActivity(origin, local, value);
        if (isEphemeralFederationActivity(activity.type)) {
          results.push({ id: activity.id, status: "ignored", reason: "sender not approved" });
          continue;
        }
        held.push(activity);
        results.push({ id: activity.id, status: "held" });
      } catch (error) {
        if (!(error instanceof SchemaError)) throw error;
        rejected++;
        results.push({ id: idOf(value), status: "rejected", reason: error.message });
      }
    }
    await redisStorage.federation.hold(origin, held);
    return { accepted: held.length, rejected, results };
  }

  /** An admin decided: apply what was held from an instance, oldest first, or throw it away. */
  static async releaseHeld(origin: string, decision: "process" | "discard"): Promise<number> {
    const held = await redisStorage.federation.takeHeld(origin);
    if (decision === "discard") return 0;
    let accepted = 0;
    for (let start = 0; start < held.length; start += 100) {
      accepted += (await this.receive(origin, held.slice(start, start + 100))).accepted;
    }
    return accepted;
  }

  /** Apply one activity. Throws only when trying again could work. */
  static async process(job: IInboxJob): Promise<void> {
    // policy may have changed while it waited: a newly blocked instance is heard no further
    if (!FederationPolicy.isAllowed(job.origin)) return;
    // and what is happening now may be over by the time a backlog reaches it
    if (!isFresh(job.activity, Date.now(), job.timing)) return;
    const handlers = require("./handlers").default as Partial<Record<FederationActivityType, InboxHandler>>;
    const handler = handlers[job.activity.type];
    if (!handler) {
      appLogger.warn("[federation] no handler for activity", { type: job.activity.type, origin: job.origin });
      return;
    }
    const instance = await InstanceRegistry.getByDomain(job.origin);
    if (!instance) return;
    try {
      await handler(job.activity, instance);
    } catch (error) {
      if (!(error instanceof InboxRejection)) throw error;
      appLogger.warn("[federation] activity rejected", {
        type: job.activity.type,
        origin: job.origin,
        reason: error.message,
      });
    }
  }

  /**
   * An activity that failed every retry. It is set aside where an admin can
   * see it, and its id forgotten, so the sender sending it again is heard.
   */
  static async giveUp(job: IInboxJob, error: Error): Promise<void> {
    // nothing to set aside: it would be stale before an admin saw it
    if (isEphemeralFederationActivity(job.activity.type)) {
      appLogger.warn("[federation] ephemeral activity failed; dropping", {
        type: job.activity.type,
        origin: job.origin,
        error: error?.message,
      });
      return;
    }
    appLogger.error("[federation] activity failed every retry", {
      type: job.activity.type,
      origin: job.origin,
      id: job.activity.id,
      error: error?.message,
    });
    await redisStorage.federation.setAside(job, error?.message ?? "failed");
    await redisStorage.federation.releaseActivity(job.activity.id);
  }
}
