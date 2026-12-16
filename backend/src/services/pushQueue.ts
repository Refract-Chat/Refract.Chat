import BeeQueue from "bee-queue";

import { NODE_ENV, REDIS_URL } from "../lib/const";
import { appLogger } from "../middleware/logging";

/**
 * Work for the push sender: a message that may notify people's phones, a call
 * ringing them, an invitation to an event, or a reminder that one they
 * accepted is about to start.
 */
export type IPushJob =
  | { kind: "message"; messageId: number }
  | { kind: "call"; channelId: number; callerId: number; startedAt: number }
  | { kind: "event_invitation"; invitationId: number }
  | {
      kind: "event_reminder";
      reminderId: number;
      userId: number;
      serverId: number;
      serverName: string;
      eventId: number;
      eventName: string;
      startsAt: string;
      canSnooze: boolean;
    };

const QUEUE_SETTINGS = {
  prefix: "refract:push",
  removeOnSuccess: true,
  removeOnFailure: true,
  // retries wait out their backoff as delayed jobs, which a worker must activate
  activateDelayedJobs: true,
};

let queue: BeeQueue<IPushJob> | null = null;
let worker = false;

function create(isWorker: boolean): BeeQueue<IPushJob> {
  const created = new BeeQueue<IPushJob>("push", { ...QUEUE_SETTINGS, isWorker, redis: { url: REDIS_URL } as any });
  created.on("error", (error) => appLogger.error("[push] queue error", { error: error.message }));
  return created;
}

/**
 * Pushes leave the request that caused them through a queue in Redis, so a
 * slow relay never holds up sending a message and every backend process
 * shares the work. Tests run without it: work is done inline.
 */
export default class PushQueue {
  static get inline(): boolean {
    return NODE_ENV === "test";
  }

  private static queue(): BeeQueue<IPushJob> {
    queue ??= create(worker);
    return queue;
  }

  /**
   * A message's or an event's pushes may be tried again when the relay refused
   * them before sending; a call's never are, since a late ring is worse than none.
   */
  static async add(job: IPushJob): Promise<void> {
    const created = this.queue().createJob(job);
    if (job.kind !== "call") created.retries(2).backoff("exponential", 2000);
    await created.save();
  }

  /** Process jobs in this process: the API server, where sockets tell who is at a client. */
  static async start(process: (job: IPushJob) => Promise<void>): Promise<void> {
    if (worker) return;
    // a producer made before start() can't process; replace it with a worker
    await this.close();
    worker = true;
    this.queue().process(8, (job) => process(job.data));
    await this.queue().ready();
    appLogger.info("[push] queue processing started");
  }

  static async close(): Promise<void> {
    const current = queue;
    queue = null;
    worker = false;
    await current?.close(5000).catch(() => undefined);
  }
}
