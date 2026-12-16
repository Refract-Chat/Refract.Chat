import { randomUUID } from "node:crypto";

import database from "../../models";
const { Instance } = database;

import ConfigLibrary from "../lib/config";
import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";
import type { IWaitingFor } from "../redis/federation";
import FederationClient, { FederationRequestError } from "./client";
import FederationDelivery from "./delivery";
import FederationPolicy from "./policy";
import FederationQueues from "./queues";
import InstanceRegistry, { FederationUnreachableError } from "./registry";

/** An instance is checked at most this often because it was in touch, or because someone is waiting on it. */
const CHECK_SOON_SECONDS = 3;
/** How many instances are told at once that we are back, when starting. */
const ANNOUNCE_CONCURRENCY = 4;
/** How often a process that sends looks for instances due a check, and for held messages past their time. */
const TICK_MS = 1000;
/** A failing tick (Redis away, say) is logged this often rather than every second. */
const TICK_WARNING_MS = 60_000;
/** Held messages past their time are looked for every this many ticks, federation on or off. */
const EXPIRE_EVERY_TICKS = 15;
/** The longest wait between looks at an instance that answers checks while something still waits for it. */
const STILL_WAITING_MAX_MS = 10 * 60_000;

const nothingWaits = (waiting: IWaitingFor) => !waiting.parked && !waiting.retrying && !waiting.held;

/**
 * Whether other instances can be reached, and what follows when one stops or
 * starts answering.
 *
 * Nothing waits longer than it has to. Whatever is for an instance that didn't
 * answer (a delivery being retried, one parked, a message held for one of its
 * channels) goes the moment the instance shows it is there: by answering any
 * request of ours, or one of the checks made of it (`ping`). Those are made
 * while something waits for it, from two seconds after it failed, doubling to
 * a minute; at once when it has been in touch with us; and when someone here
 * is waiting on it. An instance starting up says so to those it knows
 * (`announce`), so a restart is over for everyone as soon as it is over.
 *
 * One that nothing has got through to for `federation.unavailableAfterMinutes`
 * is marked unavailable: what is sent to it is parked instead of each delivery
 * retrying on its own, senders are told so, and it is checked every
 * `federation.unavailableProbeMinutes` from then on.
 */
export default class FederationAvailability {
  /**
   * A delivery to it failed in a way that may pass, or a check of it found
   * nothing. Answers whether it is now unavailable: marked so once nothing has
   * got through for long enough. That is measured from the first failure since
   * something last did, so one failure after a quiet spell is only a failure.
   * `down` says it gave no answer at all, rather than one of its own.
   */
  static async noteFailure(domain: string, options: { down?: boolean } = {}): Promise<boolean> {
    const row = await Instance.findOne({ where: { baseUrl: domain } });
    if (!row) return false;
    if (row.status === "unavailable") return true;
    const since = await redisStorage.federation.failingSince(row.id);
    const after = ConfigLibrary.getFederationConfig().unavailableAfterMinutes * 60_000;
    if (Date.now() - since < after) {
      // one that gave no answer is asked again soon; one that answered with an error is left to the retries
      if (options.down) await redisStorage.federation.armProbe(domain);
      return false;
    }
    const [changed] = await Instance.update(
      { status: "unavailable", unavailableSince: new Date() },
      { where: { id: row.id, status: "available" } },
    );
    if (changed) {
      appLogger.warn("[federation] instance unreachable; what is sent to it waits until it is back", {
        domain,
        failingSince: new Date(since).toISOString(),
      });
    }
    return true;
  }

  /**
   * It took a request of ours, or refused one: it is there. It is available
   * again if it was marked otherwise, and what waited for it goes. Called for
   * every such answer, so it costs a round trip or two to Redis when nothing
   * waits.
   *
   * `checkOnly` is for an answer to a check (`ping`) rather than to something
   * sent: what waits still goes, but the run of failures isn't over until one
   * of those gets through. An instance that answers checks while dropping what
   * is sent would otherwise never be marked unavailable, and its deliveries
   * would use up their retries instead of waiting for it.
   */
  static async reached(
    instance: { id: number; baseUrl: string; status?: string },
    options: { checkOnly?: boolean } = {},
  ): Promise<void> {
    const domain = instance.baseUrl;
    const store = redisStorage.federation;
    const waiting = await store.waitingFor(domain, options.checkOnly ? {} : { endFailingRun: instance.id });
    // the row in hand may have been read before another process marked it; anything parked says to look
    if (instance.status === "unavailable" || waiting.parked) {
      const [changed] = await Instance.update(
        { status: "available", unavailableSince: null },
        { where: { id: instance.id, status: "unavailable" } },
      );
      if (changed) appLogger.info("[federation] instance reachable again", { domain });
    }
    if (nothingWaits(waiting)) return;

    const row = await Instance.findByPk(instance.id);
    if (!row || !FederationPolicy.isAllowed(domain)) return;
    // retries waiting out their backoff run now
    if (waiting.retrying) await FederationQueues.runNow(await store.takeRetrying(domain));
    const Outbox = require("./outbox").default as typeof import("./outbox").default;
    // what was parked for it is sent, in the order it was parked, unless it still waits for an admin
    if (waiting.parked && InstanceRegistry.isTrusted(row)) await Outbox.releaseParked(domain);
    // and so are the messages held for its channels
    if (waiting.held) {
      const FederationOutgoing = require("./outgoing").default as typeof import("./outgoing").default;
      await FederationOutgoing.wake(domain);
    }
  }

  /**
   * Ask an instance whether it is there, and act on the answer. Asked even
   * while the instance is being left alone after failures: this is how that
   * ends early. False for one we don't talk to.
   */
  static async ping(domain: string): Promise<boolean> {
    if (!FederationPolicy.isAllowed(domain)) return false;
    if (!(await FederationClient.ping(domain))) return false;
    const row = await Instance.findOne({ where: { baseUrl: domain } });
    if (row) {
      await InstanceRegistry.markSeen(row.id, true);
      await this.reached(row, { checkOnly: true });
    }
    return true;
  }

  /**
   * Check an instance now, when there is reason to think it may be back and
   * something would gain from knowing: it is marked unreachable or being left
   * alone, or something waits for it. At most every few seconds per instance,
   * however often this is asked. Never fails; nobody a person is waiting on
   * should wait for it, so callers let it run on its own (tests, which do
   * their work inline, wait for it).
   */
  static async checkSoon(instance: { baseUrl: string; status?: string }): Promise<void> {
    const domain = instance.baseUrl;
    try {
      if (instance.status !== "unavailable") {
        const waiting = await redisStorage.federation.waitingFor(domain);
        if (!waiting.down && nothingWaits(waiting)) return;
      }
      if (!(await redisStorage.federation.throttle(`check-soon:${domain}`, CHECK_SOON_SECONDS))) return;
      await this.ping(domain);
    } catch (error: any) {
      appLogger.warn("[federation] could not check an instance", { domain, error: error?.message });
    }
  }

  /** `checkSoon`, started and left to run: only tests, which do their work inline, wait for it. */
  static async checkInBackground(instance: { baseUrl: string; status?: string }): Promise<void> {
    const check = this.checkSoon(instance);
    if (FederationQueues.inline) await check;
  }

  /**
   * It sent us a request we verified, so it is running. That says nothing of
   * whether we can reach it, so nothing is released on its word: it is checked,
   * and what waits for it goes when the check gets through.
   */
  static heardFrom(instance: { baseUrl: string; status?: string }): Promise<void> {
    return this.checkInBackground(instance);
  }

  /**
   * Check one instance now: an admin asked, or it is marked unreachable and
   * due. Answers whether it is reachable, and marks it so either way.
   *
   * Its well-known file is read again first, so a new address or key shows.
   * One we talk to is then asked directly whether it takes what we sign
   * (`ping`): a file can be served from a cache in front of an instance that
   * is down. One waiting for an admin, or now showing a key that does, can't
   * be asked, and counts as reachable by its file.
   */
  static async probe(row: any): Promise<boolean> {
    const domain: string = row.baseUrl;
    FederationPolicy.assertAllowed(domain);
    let fresh: any = null;
    try {
      fresh = await InstanceRegistry.resolve(domain, { refresh: true, evenIfDown: true });
    } catch (error) {
      if (!(error instanceof FederationUnreachableError)) throw error;
    }
    let reachable = !!fresh;
    if (fresh && InstanceRegistry.isTrusted(fresh)) {
      reachable = await this.ping(domain);
    } else if (fresh) {
      await InstanceRegistry.markSeen(fresh.id, true);
      await this.reached(fresh, { checkOnly: true });
    }
    if (reachable) return true;
    await row.update({ status: "unavailable", unavailableSince: row.unavailableSince ?? new Date() });
    await InstanceRegistry.markSeen(row.id, false);
    return false;
  }

  /**
   * From the cron worker each minute: every `unavailableProbeMinutes`, check the
   * instances marked unavailable, and those holding what we sent until their
   * admin approves us.
   */
  static async probeDue(): Promise<void> {
    if (!FederationPolicy.isEnabled()) return;
    const minutes = ConfigLibrary.getFederationConfig().unavailableProbeMinutes;
    // more than one cron worker: whichever claims the interval does it
    if (!(await redisStorage.federation.throttle("probe-unavailable", minutes * 60 - 30))) return;
    for (const row of await Instance.findAll({ where: { status: "unavailable" } })) {
      if (!FederationPolicy.isAllowed(row.baseUrl)) continue;
      await this.probe(row).catch((error) =>
        appLogger.warn("[federation] could not check an instance", { domain: row.baseUrl, error: error?.message }),
      );
    }
    await this.probeHeld();
  }

  /**
   * The checks that are due of instances that stopped answering a while ago at
   * most: each is asked whether it is there, and looked at again later, sooner
   * the more recently it failed. One that nothing waits for any more is left
   * alone, and one now marked unavailable is left to `probeDue`.
   */
  static async probeWaiting(now = Date.now()): Promise<void> {
    if (!FederationPolicy.isEnabled()) return;
    const due = await redisStorage.federation.claimDueProbes(now);
    await Promise.all(
      due.map((domain) =>
        this.checkDue(domain).catch((error) =>
          appLogger.warn("[federation] could not check an instance", { domain, error: error?.message }),
        ),
      ),
    );
  }

  private static async checkDue(domain: string): Promise<void> {
    const store = redisStorage.federation;
    const row = FederationPolicy.isAllowed(domain) ? await Instance.findOne({ where: { baseUrl: domain } }) : null;
    if (!row) return store.clearProbe(domain);
    // one we know but don't talk to waits for an admin, not to be reachable: asking it tells us nothing
    if (row.publicKey && !InstanceRegistry.isTrusted(row)) return store.clearProbe(domain);
    const waiting = await store.waitingFor(domain);
    // nothing waits for it and nothing is kept from it: there is nothing to find out
    if (!waiting.down && nothingWaits(waiting)) return store.clearProbe(domain);
    // the slower checks of instances marked unreachable are the cron worker's
    if (row.status === "unavailable") return store.clearProbe(domain, { keepTries: true });
    if (await this.ping(domain)) {
      // What waited is on its way. Looked at again in case it didn't go, but ever less often: an
      // instance that answers checks while dropping what is sent gets each retry run early once per
      // look, and must be marked unavailable (and its deliveries parked) before they run out
      await store.rescheduleProbe(domain, STILL_WAITING_MAX_MS);
      return;
    }
    if (await this.noteFailure(domain, { down: true })) return store.clearProbe(domain, { keepTries: true });
    await store.rescheduleProbe(domain);
  }

  private static timer: NodeJS.Timeout | null = null;
  private static warnedAt = 0;
  private static ticks = 0;

  /**
   * Keep watch, in a process that sends to other instances: make the checks
   * that are due, and give up on held messages past their time. The checks
   * stop while federation is off; what was held before then is still given
   * up on when its time comes, so its sender is told.
   */
  static start(): void {
    if (this.timer) return;
    let busy = false;
    this.timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void this.tick().finally(() => {
        busy = false;
      });
    }, TICK_MS);
    this.timer.unref?.();
  }

  static stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private static async tick(): Promise<void> {
    try {
      await this.probeWaiting();
      if (this.ticks++ % EXPIRE_EVERY_TICKS) return;
      const FederationOutgoing = require("./outgoing").default as typeof import("./outgoing").default;
      await FederationOutgoing.expire();
    } catch (error: any) {
      if (Date.now() - this.warnedAt < TICK_WARNING_MS) return;
      this.warnedAt = Date.now();
      appLogger.warn("[federation] could not look for instances to check", { error: error?.message });
    }
  }

  /**
   * Tell the instances we talk to that we are here, when starting: each one
   * that hears it checks us and sends what it was keeping for us, and each
   * that answers gets what we were keeping for it. Without this, what waited
   * out a restart would wait further for a retry or a check to come round.
   * In the background, a few at a time; one that doesn't answer is left to the
   * usual checks.
   */
  static async announce(): Promise<number> {
    if (!FederationPolicy.isEnabled()) return 0;
    const rows = await Instance.findAll({ where: { trust: "approved" } });
    const domains: string[] = rows
      .filter(
        (row: any) =>
          InstanceRegistry.isTrusted(row) &&
          row.publicKey &&
          row.federationUrl &&
          FederationPolicy.isAllowed(row.baseUrl),
      )
      .map((row: any) => row.baseUrl);
    let next = 0;
    let answered = 0;
    const work = async () => {
      while (next < domains.length) {
        const domain = domains[next++];
        if (await this.ping(domain).catch(() => false)) answered++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(ANNOUNCE_CONCURRENCY, domains.length) }, work));
    if (domains.length) {
      appLogger.info("[federation] told the instances we know that we are up", { known: domains.length, answered });
    }
    return answered;
  }

  /**
   * Instances that held what we sent until their admin approves us: once one
   * answers a signed request it has approved us and applied what it held, so
   * those deliveries arrived.
   */
  static async probeHeld(): Promise<void> {
    for (const { baseUrl: domain } of await Instance.findAll({
      where: { status: "available" },
      attributes: ["baseUrl"],
    })) {
      const held = (await redisStorage.federation.listIssues(domain)).filter(
        (issue) => issue.state === "held" && issue.code === "federation_remote_pending",
      );
      if (held.length && (await this.trustsUs(domain))) await FederationDelivery.resolve(domain, held, "delivered");
    }
  }

  /** Whether an instance takes our signed requests: a lookup of nobody is "not found" once it does. */
  private static async trustsUs(domain: string): Promise<boolean> {
    try {
      await FederationClient.request(domain, "GET", `/users/${encodeURIComponent(`user:${domain}:${randomUUID()}`)}`);
      return true;
    } catch (error) {
      return error instanceof FederationRequestError && error.status === 404;
    }
  }
}
