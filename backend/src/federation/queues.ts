import BeeQueue from "bee-queue";

import { FederationActivityType, FederationDeliveryKind, IFederationActivity } from "@refract-chat/sdk";

import { NODE_ENV, REDIS_URL } from "../lib/const";
import { appLogger, withLogContext } from "../middleware/logging";
import redisStorage from "../redis/redis";

/**
 * An outbox job: one delivery to one instance. An activity built when it was
 * queued; a snapshot to build when it is sent, so that however many changes a
 * burst makes, the other instance gets the state after all of them; or the
 * messages held for one of its channels, to send in the order they were written.
 */
export interface IOutboxJob {
  domain: string;
  activity?: IFederationActivity;
  snapshot?: { kind: "server" | "channel"; id: number };
  /** our users' messages held for a channel this instance owns (FederationOutgoing) */
  forward?: { channelId: number };
  /** what someone here sent, to tell them what became of it */
  subject?: IDeliverySubject;
  /** set while processing: how many earlier tries failed */
  attempt?: number;
  /** set while processing a job that may be retried: names it, to run that retry early (`runNow`) */
  ref?: string;
}

/** Something a person here did, followed until the other instance answers. */
export interface IDeliverySubject {
  kind: FederationDeliveryKind;
  id: number;
  channelId?: number;
  userId: number;
}

/** An inbox job: one activity another instance sent us, already verified. */
export interface IInboxJob {
  origin: string;
  activity: IFederationActivity;
  /** when the delivery carrying it was signed (its sender's clock) and taken (ours); see `isFresh` */
  timing?: IInboxTiming;
}

export interface IInboxTiming {
  sentAt: number;
  receivedAt: number;
}

/**
 * Activities are queued in lanes by what they are about, each worked on its
 * own, so a backlog in one (snapshots for an instance that was down, say)
 * never holds up another, and who is typing or in a call goes straight
 * through. The `live` lane carries the ephemeral ones.
 */
export type FederationLane = "users" | "servers" | "channels" | "messages" | "live";

export interface ILanePolicy {
  /** tries after the first, for a received activity's handler and for a delivery */
  inboxRetries: number;
  outboxRetries: number;
  /** the first wait between tries, doubling each time */
  backoffMs: number;
  /** jobs each processing process works on at once */
  concurrency: number;
  /** only worth applying while fresh: never held, parked or set aside */
  ephemeral: boolean;
}

/** About 8.5 minutes of retrying a handler, and two and a quarter hours of retrying a delivery. */
const STORED: ILanePolicy = { inboxRetries: 8, outboxRetries: 12, backoffMs: 2000, concurrency: 8, ephemeral: false };

export const LANES: Record<FederationLane, ILanePolicy> = {
  users: STORED,
  servers: STORED,
  channels: STORED,
  messages: STORED,
  // a couple of quick tries, and then the next update carries the state anyway
  live: { inboxRetries: 2, outboxRetries: 2, backoffMs: 500, concurrency: 32, ephemeral: true },
};

/** Which lane each activity goes in. Typed over every activity, so a new one must be given one. */
const LANE_OF: Record<FederationActivityType, FederationLane> = {
  "user.updated": "users",
  "friend.requested": "users",
  "friend.accepted": "users",
  "friend.removed": "users",
  "server.snapshot": "servers",
  "server.soundboard.updated": "servers",
  "server.removed": "servers",
  "server.invite.updated": "servers",
  "channel.snapshot": "channels",
  "channel.removed": "channels",
  "channel.members.declined": "channels",
  "message.created": "messages",
  "message.updated": "messages",
  "message.deleted": "messages",
  "channel.live.updated": "live",
  "channel.call.ringing": "live",
  "channel.call.cancelled": "live",
  "channel.call.user": "live",
  "channel.typing.set": "live",
  "channel.typing.updated": "live",
  "channel.buzz.sent": "live",
  "channel.buzz": "live",
  "user.presence.updated": "live",
  "channel.activity.updated": "live",
  "server.calendar.updated": "live",
};

export function laneOf(type: FederationActivityType): FederationLane {
  return LANE_OF[type];
}

/** An outbox job's lane: its activity's, or for a snapshot built when sent, that of what it snapshots. */
export function laneOfJob(job: IOutboxJob): FederationLane {
  if (job.activity) return laneOf(job.activity.type);
  if (job.forward) return "messages";
  return job.snapshot?.kind === "server" ? "servers" : "channels";
}

/**
 * What a job is, by the one name its log entries and delivery tracking both
 * use: its activity's type, or for one built when it is sent, what it sends.
 */
export function activityOfJob(job: Pick<IOutboxJob, "activity" | "snapshot" | "forward">): string {
  if (job.activity) return job.activity.type;
  return job.forward ? "message.forward" : `${job.snapshot?.kind}.snapshot`;
}

/**
 * Make retries that are waiting out their backoff due now. bee-queue keeps a
 * queue's waiting retries in a sorted set by when each is due, and tells its
 * workers of an earlier one on a channel; it has no call to bring one forward,
 * so this does what its own timer does when the time comes. Only a job still
 * waiting is touched: one running, done or gone is left alone.
 */
const RUN_NOW = `local moved = 0
for i = 1, #ARGV do
  if redis.call("zscore", KEYS[1], ARGV[i]) then
    redis.call("zadd", KEYS[1], 0, ARGV[i])
    moved = moved + 1
  end
end
if moved > 0 then redis.call("publish", KEYS[2], "0") end
return moved`;

const QUEUE_SETTINGS = {
  prefix: "refract:fed",
  removeOnSuccess: true,
  removeOnFailure: true,
  // retries wait out their backoff as delayed jobs, which a worker must activate
  activateDelayedJobs: true,
};
/** How often jobs a crashed worker was holding are looked for and run again. */
const STALLED_CHECK_MS = 5000;

type QueueName = `${"inbox" | "outbox"}:${FederationLane}`;

const queues: Partial<Record<QueueName, BeeQueue<any>>> = {};
const processing = new Set<QueueName>();

/**
 * What every entry logged for a job says, for whatever reads the log to count
 * and follow by: which job, which instance and which activity. A job with no
 * activity yet (one built when it is sent) has no id to give, so it says what
 * it is about instead.
 */
function logFieldsOf(name: QueueName, id: string, data: Partial<IInboxJob & IOutboxJob>): Record<string, unknown> {
  return {
    queue: name,
    job: id,
    peer: data.origin ?? data.domain,
    activity: activityOfJob(data),
    activityId: data.activity?.id,
    ...(data.snapshot ? { [`${data.snapshot.kind}Id`]: data.snapshot.id } : {}),
    ...(data.forward ? { channelId: data.forward.channelId } : {}),
    attempt: data.attempt,
  };
}

/**
 * Hear of a job only once it has failed its last retry. bee-queue's `failed`
 * fires for every failed try, including one it is about to retry; the try
 * that ends a job is `failed:fatal`, which its types leave out. It comes from
 * bee-queue's own loop, after the try has ended, so what is logged of it is
 * given the job's fields here.
 */
function onGivenUp<T>(name: QueueName, worker: BeeQueue<T>, heard: (job: BeeQueue.Job<T>, error: Error) => void): void {
  (worker as any).on("failed:fatal", (job: BeeQueue.Job<T>, error: Error) =>
    withLogContext(logFieldsOf(name, job.id, job.data as Partial<IInboxJob & IOutboxJob>), () => heard(job, error)),
  );
}

function queue<T>(name: QueueName): BeeQueue<T> {
  if (!queues[name]) {
    const created = new BeeQueue<T>(name, {
      ...QUEUE_SETTINGS,
      isWorker: processing.has(name),
      redis: { url: REDIS_URL } as any,
    });
    created.on("error", (error) => appLogger.error(`[federation] ${name} queue error`, { error: error.message }));
    queues[name] = created;
  }
  return queues[name] as BeeQueue<T>;
}

/**
 * The federation queues, in Redis through bee-queue, so deliveries and
 * received events survive restarts and are shared by every backend process.
 * Any process can add to them; those that process them are the API server
 * (`queueWorkers: inline`) or `-w inbox` and `-w outbox` workers.
 *
 * Tests run without them: work is done inline, as soon as it is queued.
 */
export default class FederationQueues {
  static get inline(): boolean {
    return NODE_ENV === "test";
  }

  static outbox(lane: FederationLane): BeeQueue<IOutboxJob> {
    return queue<IOutboxJob>(`outbox:${lane}`);
  }

  static inbox(lane: FederationLane): BeeQueue<IInboxJob> {
    return queue<IInboxJob>(`inbox:${lane}`);
  }

  /** Process every inbox lane in this process. `failed` hears of each job that failed its last retry. */
  static async startInbox(
    process: (job: IInboxJob) => Promise<void>,
    failed: (job: IInboxJob, error: Error) => Promise<void>,
  ): Promise<void> {
    for (const lane of Object.keys(LANES) as FederationLane[]) {
      const name: QueueName = `inbox:${lane}`;
      const inbox = await this.startProcessing<IInboxJob>(name, LANES[lane].concurrency, process);
      onGivenUp(name, inbox, (job, error) => {
        failed(job.data, error).catch((failure) =>
          appLogger.error("[federation] could not set a failed activity aside", { error: failure?.message }),
        );
      });
    }
  }

  /** Process every outbox lane in this process. `failed` hears of each delivery that failed its last retry. */
  static async startOutbox(
    process: (job: IOutboxJob) => Promise<void>,
    failed: (job: IOutboxJob, error: Error) => Promise<void> = async () => undefined,
  ): Promise<void> {
    for (const lane of Object.keys(LANES) as FederationLane[]) {
      const name: QueueName = `outbox:${lane}`;
      const { concurrency, outboxRetries: retries } = LANES[lane];
      // bee-queue counts a job's retries down as it uses them
      const outbox = await this.startProcessing<IOutboxJob>(name, concurrency, process, (job) => {
        // only a retry is marked; jobs saved without retries (older ones) have none to count
        const attempt = retries - (job.options.retries ?? retries);
        // and only a job with a retry left is named: no other can be waiting for one
        const ref = (job.options.retries ?? 0) > 0 ? `${name}|${job.id}` : undefined;
        if (attempt <= 0 && !ref) return job.data;
        return { ...job.data, ...(attempt > 0 ? { attempt } : {}), ...(ref ? { ref } : {}) };
      });
      onGivenUp(name, outbox, (job, error) => {
        failed(job.data, error).catch((failure) =>
          appLogger.error("[federation] could not report a failed delivery", { error: failure?.message }),
        );
      });
    }
  }

  /**
   * Run now the retries these refs name (`IOutboxJob.ref`), instead of when
   * their backoff ends: the instance they are for has just answered. Answers
   * how many were still waiting.
   */
  static async runNow(refs: Iterable<string>): Promise<number> {
    const byQueue = new Map<string, string[]>();
    for (const ref of refs) {
      const split = ref.lastIndexOf("|");
      if (split <= 0) continue;
      const name = ref.slice(0, split);
      byQueue.set(name, [...(byQueue.get(name) ?? []), ref.slice(split + 1)]);
    }
    let moved = 0;
    for (const [name, ids] of byQueue) {
      const prefix = `${QUEUE_SETTINGS.prefix}:${name}:`;
      moved += Number(
        await redisStorage.client.eval(RUN_NOW, {
          keys: [`${prefix}delayed`, `${prefix}earlierDelayed`],
          arguments: ids,
        }),
      );
    }
    return moved;
  }

  private static async startProcessing<T>(
    name: QueueName,
    concurrency: number,
    process: (job: T) => Promise<void>,
    dataOf: (job: BeeQueue.Job<T>) => T = (job) => job.data,
  ) {
    if (processing.has(name)) return queue<T>(name);
    // a producer made before now can't process; replace it with a worker
    await queues[name]?.close(5000).catch(() => undefined);
    delete queues[name];
    processing.add(name);
    const worker = queue<T>(name);
    // everything a job logs says which job, which instance and which activity it was
    worker.process(concurrency, (job) => {
      const data = dataOf(job);
      return withLogContext(logFieldsOf(name, job.id, data as Partial<IInboxJob & IOutboxJob>), () => process(data));
    });
    await worker.ready();
    // a job a crashed process was working on goes back to the queue rather than being lost
    worker.checkStalledJobs(STALLED_CHECK_MS, (error) => {
      if (error) appLogger.error(`[federation] could not check the ${name} for stalled jobs`, { error: error.message });
    });
    appLogger.info(`[federation] ${name} processing started`);
    return worker;
  }

  static async close(): Promise<void> {
    const open = Object.values(queues).filter((entry): entry is BeeQueue<any> => !!entry);
    for (const name of Object.keys(queues) as QueueName[]) delete queues[name];
    processing.clear();
    await Promise.all(open.map((entry) => entry.close(5000).catch(() => undefined)));
  }
}
