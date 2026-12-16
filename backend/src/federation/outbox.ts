import { randomUUID } from "node:crypto";

import {
  FEDERATION_EPHEMERAL_MAX_AGE_MS,
  FederationActivityType,
  IFederationActivity,
  IFederationActivityPayloads,
  IFederationInboxResult,
  displayInstanceDomain,
} from "@refract-chat/sdk";

import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";
import { FederationRequestError } from "./client";
import FederationPolicy from "./policy";
import FederationQueues, { IDeliverySubject, IOutboxJob, LANES, activityOfJob, laneOfJob } from "./queues";
import InstanceRegistry, { FederationUnreachableError } from "./registry";
import { getTransport } from "./transport";
import FederationAvailability from "./availability";
import FederationDelivery, { IDelivery, IDeliveryProblem } from "./delivery";

/** The instance a job is for, as people read its name. */
function name(job: IOutboxJob): string {
  return displayInstanceDomain(job.domain);
}

/** A job as delivery tracking knows it: which delivery it is, and who to tell. */
function deliveryOf(job: IOutboxJob): IDelivery {
  return {
    domain: job.domain,
    key:
      job.activity?.id ??
      (job.forward ? `forward:${job.forward.channelId}` : `snapshot:${job.snapshot?.kind}:${job.snapshot?.id}`),
    activityType: activityOfJob(job),
    subject: job.subject,
    // without the marks of this attempt: sending it again sets them afresh
    job: { ...job, attempt: undefined, ref: undefined },
  };
}

/** Keep and tell a delivery's problem; what is only worth sending while fresh is never tracked. */
async function report(job: IOutboxJob, problem: IDeliveryProblem): Promise<void> {
  if (LANES[laneOfJob(job)].ephemeral) return;
  await FederationDelivery.problem(deliveryOf(job), problem);
}

/** What a sender hears while an instance can't be reached. */
function unavailable(job: IOutboxJob): IDeliveryProblem {
  return {
    state: "unavailable",
    code: "federation_instance_unreachable",
    message: `${name(job)} is unreachable; it will be sent when it is back.`,
  };
}

/** What a log line says about a job. */
function describe(job: IOutboxJob) {
  return { domain: job.domain, type: activityOfJob(job) };
}

/** Snapshot changes this close together become one delivery of the state after them all. */
const SNAPSHOT_COALESCE_MS = 2000;

export function createActivity<T extends FederationActivityType>(
  type: T,
  payload: IFederationActivityPayloads[T],
  actor: string | null = null,
): IFederationActivity<T> {
  const origin = FederationPolicy.localDomain();
  return {
    id: `activity:${origin}:${randomUUID()}`,
    type,
    origin,
    actor,
    createdAt: new Date().toISOString(),
    payload,
  } as IFederationActivity<T>;
}

/**
 * Events on their way to other instances, delivered in the background and
 * retried with growing gaps while the other instance is down.
 *
 * Publishing never throws: a change made here has already happened, and
 * another instance being unreachable must not undo it or fail the request.
 */
export default class Outbox {
  /** `subject` is what someone here sent, when they should hear what each instance made of it. */
  static async publish(
    activity: IFederationActivity,
    domains: Iterable<string>,
    subject?: IDeliverySubject,
  ): Promise<void> {
    await this.enqueue([...new Set(domains)].map((domain) => ({ domain, activity, subject })));
  }

  /**
   * Send the current state of a server or conversation we own. Built when it
   * is sent, and bursts of changes are coalesced, so one delivery carries the
   * state after them all.
   */
  static async publishSnapshot(kind: "server" | "channel", id: number, domains: Iterable<string>): Promise<void> {
    await this.enqueue([...new Set(domains)].map((domain) => ({ domain, snapshot: { kind, id } })));
  }

  /**
   * Send the messages held for a channel another instance owns, in the order
   * they were written (FederationOutgoing). Asked for whenever one is held
   * and whenever its instance answers; several close together are one job.
   */
  static async forward(domain: string, channelId: number): Promise<void> {
    await this.enqueue([{ domain, forward: { channelId } }]);
  }

  private static async enqueue(jobs: IOutboxJob[]): Promise<void> {
    const wanted = jobs.filter((job) => FederationPolicy.isAllowed(job.domain));
    if (!wanted.length) return;
    // whoever sent it sees it on its way until the instance answers
    for (const job of wanted) {
      if (job.subject && !LANES[laneOfJob(job)].ephemeral) await FederationDelivery.pending(deliveryOf(job));
    }

    if (FederationQueues.inline) {
      for (const job of wanted) await this.process(job).catch(() => undefined);
      return;
    }

    const bucket = Math.floor(Date.now() / SNAPSHOT_COALESCE_MS);
    for (const job of wanted) {
      try {
        const lane = laneOfJob(job);
        const policy = LANES[lane];
        const queued = FederationQueues.outbox(lane)
          .createJob(job)
          .retries(policy.outboxRetries)
          .backoff("exponential", policy.backoffMs);
        if (job.snapshot) queued.setId(`snapshot:${job.snapshot.kind}:${job.snapshot.id}:${job.domain}:${bucket}`);
        if (job.forward) queued.setId(`forward:${job.forward.channelId}:${bucket}`);
        await queued.save();
      } catch (error: any) {
        appLogger.error("[federation] could not queue delivery", { domain: job.domain, error: error?.message });
      }
    }
  }

  /** Deliver one job. Throws only when trying again later could work. */
  static async process(job: IOutboxJob): Promise<void> {
    if (job.forward) return this.processForward(job);
    if (!FederationPolicy.isAllowed(job.domain)) return;
    const ephemeral = LANES[laneOfJob(job)].ephemeral;
    // what is happening now, told too late, is wrong: the next update carries the state anyway
    const age = job.activity ? Date.now() - Date.parse(job.activity.createdAt) : 0;
    if (ephemeral && age > FEDERATION_EPHEMERAL_MAX_AGE_MS) return;

    let instance;
    try {
      // reading its well-known file if we never have; unreachable throws, and is retried
      instance = await InstanceRegistry.resolve(job.domain);
    } catch (error: any) {
      return this.failedForNow(job, error);
    }
    if (instance.trust === "rejected") {
      if (ephemeral) return;
      appLogger.warn("[federation] not delivered: instance is blocked here", describe(job));
      return report(job, {
        state: "failed",
        code: "federation_instance_blocked",
        message: `This instance does not connect to ${name(job)}.`,
      });
    }
    // waiting for an admin: kept, in order, for when it is approved, unless it would be stale by then
    if (!InstanceRegistry.isTrusted(instance)) {
      if (ephemeral) return;
      appLogger.info("[federation] delivery parked until an admin here approves the instance", describe(job));
      return this.park(job, {
        state: "held",
        code: "instance_pending_approval",
        message: `Waiting for an administrator here to approve ${name(job)}.`,
      });
    }
    // unreachable for a while: kept until it is back, rather than each delivery retrying alone
    if (instance.status === "unavailable") {
      if (ephemeral) return;
      return this.park(job, unavailable(job));
    }

    let activity = job.activity ?? null;
    if (!activity && job.snapshot) {
      // built now, from the state as it is, rather than when it was queued
      const FederationSnapshots = require("./snapshots").default as typeof import("./snapshots").default;
      activity = await FederationSnapshots.activityFor(job.snapshot.kind, job.snapshot.id, job.domain);
    }
    if (!activity) return;

    let results: IFederationInboxResult[] | void;
    try {
      results = await getTransport().deliver(job.domain, [activity]);
    } catch (error: any) {
      if (error instanceof FederationRequestError && !error.retryable) {
        appLogger.warn("[federation] delivery refused; dropping", {
          domain: job.domain,
          type: activity.type,
          code: error.code,
          message: error.message,
        });
        return report(job, { state: "failed", code: error.code, message: error.message });
      }
      return this.failedForNow(job, error);
    }
    const result = results?.find((entry) => entry.id === activity.id);
    const logged = { domain: job.domain, type: activity.type, id: activity.id };
    if (result?.status === "held") {
      appLogger.info("[federation] delivered, and held until an admin there approves this instance", logged);
      return report(job, {
        state: "held",
        code: "federation_remote_pending",
        message: `Waiting for an administrator of ${name(job)} to approve this instance.`,
      });
    }
    if (result?.status === "rejected") {
      appLogger.warn("[federation] delivered, and refused", { ...logged, reason: result.reason });
      return report(job, {
        state: "failed",
        code: "federation_remote_rejected",
        message: `${name(job)} refused it${result.reason ? `: ${result.reason}` : "."}`,
      });
    }
    appLogger.debug("[federation] delivered", { ...logged, status: result?.status });
    await FederationDelivery.arrived(deliveryOf(job));
  }

  /**
   * Send the messages held for one channel. Each is sent, or refused, on its
   * own: for an instance we no longer talk to they fail with that as the
   * reason, so this runs whatever policy now says. Only an instance that can't
   * take them now makes the job wait, as any other delivery to it would.
   */
  private static async processForward(job: IOutboxJob): Promise<void> {
    const instance = FederationPolicy.isAllowed(job.domain) ? await InstanceRegistry.getByDomain(job.domain) : null;
    if (instance?.status === "unavailable" && InstanceRegistry.isTrusted(instance)) {
      return this.park(job, unavailable(job));
    }
    const FederationOutgoing = require("./outgoing").default as typeof import("./outgoing").default;
    try {
      await FederationOutgoing.drain(job.forward!.channelId, job.domain);
    } catch (error: any) {
      // anything else (the database away, another process already sending them) is the queue's to retry
      if (!(error instanceof FederationRequestError && error.retryable)) throw error;
      return this.failedForNow(job, error);
    }
    await FederationDelivery.arrived(deliveryOf(job));
  }

  /**
   * A try that may work later. The sender hears it is being retried; once the
   * instance has been out of reach long enough it is marked unavailable and the
   * job waits for it instead. Otherwise it throws, for the queue to retry, and
   * that retry is named so it runs the moment the instance answers anything
   * rather than when its backoff ends.
   */
  private static async failedForNow(job: IOutboxJob, error: any): Promise<void> {
    if (LANES[laneOfJob(job)].ephemeral) throw error;
    // no answer at all, rather than an error of its own: it is asked again soon, and this goes when it answers
    const down = (error instanceof FederationRequestError && error.down) || error instanceof FederationUnreachableError;
    if (await FederationAvailability.noteFailure(job.domain, { down })) return this.park(job, unavailable(job));
    if (job.ref && down) await redisStorage.federation.noteRetrying(job.domain, job.ref);
    appLogger.warn("[federation] delivery failed; will retry", { ...describe(job), error: error?.message });
    const { outboxRetries, backoffMs } = LANES[laneOfJob(job)];
    const attempt = job.attempt ?? 0;
    await report(job, {
      state: "retrying",
      code: "federation_instance_unreachable",
      message: `Can't reach ${name(job)} yet; trying again.`,
      // bee-queue's exponential backoff doubles from `backoffMs` with each retry it uses
      ...(attempt < outboxRetries ? { nextAt: new Date(Date.now() + backoffMs * 2 ** attempt) } : {}),
    });
    throw error;
  }

  /** Keep a job for later, telling whoever sent it why; any it pushes out of a full list fail. */
  private static async park(job: IOutboxJob, problem: IDeliveryProblem): Promise<void> {
    const dropped = (await redisStorage.federation.park(job.domain, job)) as IOutboxJob[];
    await report(job, problem);
    for (const old of dropped) {
      await report(old, {
        state: "failed",
        code: "federation_instance_unreachable",
        message: `Too much was waiting for ${name(old)}; this was given up on.`,
      });
    }
  }

  /** A delivery that failed every retry: its sender is told it didn't arrive. */
  static async giveUp(job: IOutboxJob, error: Error): Promise<void> {
    if (LANES[laneOfJob(job)].ephemeral) return;
    appLogger.error("[federation] delivery failed every retry", { ...describe(job), error: error?.message });
    await report(job, {
      state: "failed",
      code: "federation_instance_unreachable",
      message: `${name(job)} could not be reached.`,
    });
  }

  /** Send again what an admin retries. */
  static async resend(jobs: IOutboxJob[]): Promise<void> {
    await this.enqueue(jobs);
  }

  /**
   * Send everything parked for an instance, in the order it was parked. A
   * snapshot is built when sent, and a channel's held messages are all sent
   * by one job, so one of each per server, conversation or channel is enough.
   */
  static async releaseParked(domain: string): Promise<number> {
    const parked = (await redisStorage.federation.takeParked(domain)) as IOutboxJob[];
    const once = new Set<string>();
    const jobs = parked.filter((job) => {
      if (!job.snapshot && !job.forward) return true;
      const key = job.forward ? `forward:${job.forward.channelId}` : `${job.snapshot!.kind}:${job.snapshot!.id}`;
      if (once.has(key)) return false;
      once.add(key);
      return true;
    });
    await this.enqueue(jobs);
    return jobs.length;
  }

  /** Forget everything parked for an instance an admin refused. */
  static async discardParked(domain: string): Promise<void> {
    await redisStorage.federation.takeParked(domain);
  }
}
