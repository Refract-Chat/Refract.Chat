import assert from "node:assert/strict";
import { afterEach, describe, it } from "mocha";
import { FEDERATION_ACTIVITY_TYPES, isEphemeralFederationActivity, type IFederationActivity } from "@refract-chat/sdk";
import FederationQueues, { LANES, laneOf, laneOfJob, type IOutboxJob } from "../../src/federation/queues";
import { appLogger } from "../../src/middleware/logging";
import PushQueue, { type IPushJob } from "../../src/services/pushQueue";

async function deliveredWithin<T>(delivery: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      delivery,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Queued work was not delivered within 5 seconds")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A log entry's fields, in either LOG_FORMAT. */
function fieldsOf(line: string): Record<string, string> {
  const text = line.trim();
  if (text.startsWith("{")) {
    return Object.fromEntries(Object.entries(JSON.parse(text)).map(([key, value]) => [key, String(value)]));
  }
  return Object.fromEntries([...text.matchAll(/ (\w+)=(\S+)/g)].map((match) => [match[1], match[2]]));
}

/** The entries saying `marker` that are logged while `work` runs, kept out of the test output. */
async function loggedDuring(marker: string, work: () => Promise<void>): Promise<Record<string, string>[]> {
  const lines: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((chunk: any, ...rest: any[]) => {
    if (!String(chunk).includes(marker)) return (write as any).call(process.stdout, chunk, ...rest);
    lines.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    await work();
  } finally {
    process.stdout.write = write;
  }
  return lines.map(fieldsOf);
}

describe("Redis queue adapters", () => {
  afterEach(async () => {
    await Promise.all([PushQueue.close(), FederationQueues.close()]);
  });

  it("delivers persisted push work when a producer becomes a worker", async () => {
    const payload: IPushJob = { kind: "call", channelId: 7, callerId: 3, startedAt: 1000 };
    let receive!: (job: IPushJob) => void;
    const delivery = new Promise<IPushJob>((resolve) => {
      receive = resolve;
    });
    await PushQueue.add(payload);
    await PushQueue.start(async (job) => receive(job));
    assert.deepEqual(await deliveredWithin(delivery), payload);
  });

  it("delivers persisted federation work after replacing its producer with a worker", async () => {
    const payload: IOutboxJob = { domain: "queue.example.test", snapshot: { kind: "channel", id: 9 } };
    let receive!: (job: IOutboxJob) => void;
    const delivery = new Promise<IOutboxJob>((resolve) => {
      receive = resolve;
    });
    await FederationQueues.outbox(laneOfJob(payload)).createJob(payload).save();
    await FederationQueues.startOutbox(async (job) => receive(job));
    assert.deepEqual(await deliveredWithin(delivery), payload);
  });

  it("says a delivery was given up on only after its last retry, not after each failed try", async () => {
    const payload: IOutboxJob = { domain: "queue.example.test", snapshot: { kind: "channel", id: 11 } };
    const tries: IOutboxJob[] = [];
    const givenUp: string[] = [];
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await FederationQueues.outbox(laneOfJob(payload)).createJob(payload).retries(2).backoff("exponential", 50).save();
    await FederationQueues.startOutbox(
      async (job) => {
        tries.push(job);
        throw new Error(`try ${tries.length} failed`);
      },
      async (_job, error) => {
        givenUp.push(error.message);
        finish();
      },
    );
    await deliveredWithin(done);
    // bee-queue also fires its `failed` event for the two tries it went on to retry
    assert.equal(tries.length, 3);
    assert.deepEqual(givenUp, ["try 3 failed"]);
  });

  it("runs a waiting retry at once when asked, instead of when its backoff ends", async () => {
    const payload: IOutboxJob = { domain: "queue.example.test", snapshot: { kind: "channel", id: 12 } };
    let failed!: (ref: string) => void;
    const firstTry = new Promise<string>((resolve) => {
      failed = resolve;
    });
    let receive!: (job: IOutboxJob) => void;
    const retried = new Promise<IOutboxJob>((resolve) => {
      receive = resolve;
    });
    // left alone, its retry would come a minute after it failed
    await FederationQueues.outbox(laneOfJob(payload)).createJob(payload).retries(1).backoff("fixed", 60_000).save();
    let tries = 0;
    await FederationQueues.startOutbox(async (job) => {
      if (++tries > 1) return receive(job);
      // named while it can still be retried; told once the queue has put it aside to wait
      setTimeout(() => failed(job.ref!), 100);
      throw new Error("the instance didn't answer");
    });
    const ref = await deliveredWithin(firstTry);
    assert.match(ref, /^outbox:channels\|/);
    // one that isn't waiting is left alone
    assert.equal(await FederationQueues.runNow([`outbox:channels|not-a-job`]), 0);
    assert.equal(await FederationQueues.runNow([ref]), 1);
    // its last try has no retry after it, so it isn't named
    assert.equal((await deliveredWithin(retried)).ref, undefined);
    assert.equal(tries, 2);
    // it ran, so it no longer waits to
    assert.equal(await FederationQueues.runNow([ref]), 0);
  });

  it("names the job, the instance and the activity in all a job logs, to its being given up on", async () => {
    const domain = "queue.example.test";
    const activity = {
      id: "activity:here.example.test:1",
      type: "channel.removed",
      origin: "here.example.test",
      actor: null,
      createdAt: new Date().toISOString(),
      payload: {},
    } as unknown as IFederationActivity;
    // one to a lane, so an entry's queue says which it is about
    const jobs: { payload: IOutboxJob; fields: Record<string, string> }[] = [
      {
        payload: { domain, activity },
        fields: { queue: "outbox:channels", activity: "channel.removed", activityId: activity.id },
      },
      // built when they are sent, so named for what they send and what it is about
      {
        payload: { domain, snapshot: { kind: "server", id: 4 } },
        fields: { queue: "outbox:servers", activity: "server.snapshot", serverId: "4" },
      },
      {
        payload: { domain, forward: { channelId: 21 } },
        fields: { queue: "outbox:messages", activity: "message.forward", channelId: "21" },
      },
    ];
    let givenUp = 0;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const entries = await loggedDuring("queue log check", async () => {
      for (const { payload } of jobs) await FederationQueues.outbox(laneOfJob(payload)).createJob(payload).save();
      await FederationQueues.startOutbox(
        async () => {
          // fatal, as it is written whatever LOG_LEVEL the tests run at
          appLogger.fatal("queue log check: tried");
          throw new Error("the instance didn't answer");
        },
        async () => {
          // heard from the queue's own loop, after the try that logged above has ended
          appLogger.fatal("queue log check: given up on");
          if (++givenUp === jobs.length) finish();
        },
      );
      await deliveredWithin(done);
    });
    for (const { fields } of jobs) {
      const about = entries.filter((entry) => entry.queue === fields.queue);
      assert.equal(about.length, 2, `${fields.activity}: its try and its being given up on both say which queue`);
      for (const entry of about) {
        assert.ok(entry.job, `${fields.activity}: names the job`);
        assert.equal(entry.peer, domain, `${fields.activity}: names the instance`);
        for (const [key, value] of Object.entries(fields)) assert.equal(entry[key], value, `${fields.activity} ${key}`);
      }
    }
  });

  it("puts each federation activity in a lane, and the ephemeral ones in the live lane", () => {
    for (const type of FEDERATION_ACTIVITY_TYPES) {
      assert.ok(LANES[laneOf(type)], `${type} has a lane`);
      assert.equal(laneOf(type) === "live", isEphemeralFederationActivity(type), type);
    }
  });
});
