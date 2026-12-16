import { RedisStorage } from "./redis";
import type {
  FederationDeliveryKind,
  FederationDeliveryState,
  IAdminFederationIssueState,
  ISoundboardCategory,
  ISoundboardSound,
} from "@refract-chat/sdk";

/** a soundboard synced from its server's instance: its version, and the sounds as served here */
export interface IReceivedSoundboard {
  version: number;
  sounds: ISoundboardSound[];
  categories: ISoundboardCategory[];
  uncategorizedPosition?: number;
}

/** How many activities that failed every retry are kept for an admin to look at. */
const SET_ASIDE_LIMIT = 10_000;
/**
 * Events from an instance waiting for approval are kept until an admin
 * decides, up to this many; past it the oldest go. The instance is verified,
 * but not yet trusted not to flood us.
 */
const HELD_LIMIT = 10_000;
/** Deliveries kept for an instance awaiting approval, newest kept; see `park`. */
const PARKED_LIMIT = 50_000;
/** How long an instance can wait for approval, with nothing new for it, before what is parked goes. */
const PARKED_SECONDS = 30 * 24 * 60 * 60;
/** How long a deleted copy's GUID refuses events about it: longer than any delivery is retried. */
const TOMBSTONE_SECONDS = 7 * 24 * 60 * 60;
/** How long a client's nonce keeps naming the same message: far longer than anyone retries a send. */
const NONCE_SECONDS = 24 * 60 * 60;
/** How long we remember what our users sent elsewhere: longer than any delivery is retried. */
const MINTED_SECONDS = 7 * 24 * 60 * 60;
/**
 * How long the masks someone elsewhere shows our users are kept. Every
 * presence update renews them, and people come and go online far more often.
 */
const REMOTE_MASK_SECONDS = 30 * 24 * 60 * 60;
const REACTION_CACHE_SECONDS = 30 * 24 * 60 * 60;
/** How long where a first delivery stands is kept for whoever sent it: as long as a delivery can wait. */
const DELIVERY_SECONDS = PARKED_SECONDS;
/**
 * Failures to reach an instance count as one run while each comes within this
 * long of the last: longer than the longest wait between an outbox job's retries.
 */
const FAILING_RUN_GAP_SECONDS = 2 * 60 * 60;
/** How long a waiting retry stays named for running it early: longer than the longest wait between a job's retries. */
const RETRYING_SECONDS = 3 * 60 * 60;
/** The first wait before an instance that stopped answering is checked, doubling to the longest. */
const PROBE_FIRST_MS = 2000;
const PROBE_MAX_MS = 60_000;
/** A check being made isn't made again by another process for this long. */
const PROBE_CLAIM_MS = 30_000;
/** How long a held message that failed stays for its sender to see, send again or discard. */
const HELD_FAILED_SECONDS = 24 * 60 * 60;

/** How long before the check after `tries` checks of an instance in a row. */
export function probeDelayMs(tries: number, maxMs = PROBE_MAX_MS): number {
  return Math.min(maxMs, PROBE_FIRST_MS * 2 ** Math.min(Math.max(tries, 0), 20));
}

/**
 * A message one of our users wrote for a channel another instance owns, held
 * here while that instance can't be reached (FederationOutgoing).
 */
export interface IHeldMessage {
  /** the name we gave it, which it keeps once its channel's owner stores it */
  guid: string;
  /** the client's own name for it, to match the row it already shows */
  nonce: string | null;
  userId: number;
  channelId: number;
  channelGuid: string;
  domain: string;
  /** in our own form: mentions by our ids */
  content: string;
  replyToMessageId: number | null;
  replyToGuid: string | null;
  urgent: boolean;
  mediaIds: number[];
  state: "queued" | "failed";
  queuedAt: number;
  /** when it is given up on */
  expiresAt: number;
  /** why it failed */
  code?: string;
  message?: string;
}

/** What waits for an instance to answer, and whether it is being left alone after failures. */
export interface IWaitingFor {
  parked: number;
  retrying: number;
  held: number;
  down: boolean;
}

// due checks are claimed by moving them on, so two processes never make the same one
const CLAIM_DUE_PROBES = `local due = redis.call("zrangebyscore", KEYS[1], 0, ARGV[1], "LIMIT", 0, ARGV[2])
for _, domain in ipairs(due) do redis.call("zadd", KEYS[1], ARGV[3], domain) end
return due`;

/** A delivery to one instance that had trouble, for admins: why, how often, and the job to send again. */
export interface IDeliveryIssue {
  /** names it among that instance's deliveries: its activity id, or the snapshot it builds */
  key: string;
  activityType: string;
  /** what a person here did, when it is about that */
  subject?: { kind: FederationDeliveryKind; id: number; channelId?: number; userId: number };
  state: IAdminFederationIssueState;
  code: string;
  message: string;
  attempts: number;
  firstAt: number;
  lastAt: number;
  /** when a retrying delivery is tried next */
  nextAt?: number;
  /** the outbox job, to send again */
  job: object;
}

/** A stored JSON value, or null when it can't be read: as if never kept. */
function parseJson<T>(value: string): T | null {
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export interface IReactionSyncState {
  version: number;
  pending: boolean;
}

/** A message one of our users sent to a channel another instance owns, as we named and sent it. */
export interface IMintedMessage {
  userId: number;
  channelGuid: string;
  /** in our own form: mentions by our ids */
  content: string;
}

/**
 * Short-lived federation bookkeeping: which inbox activities have been seen,
 * which deleted copies late events must not bring back, what failed for good,
 * and throttles on work that would be wasteful to repeat (refetching another
 * instance's keys, refreshing a copy of a remote server).
 *
 * Plain keys with a TTL claimed with SET NX, so the check and the claim are one
 * atomic step across every backend process.
 */
const PEER_FAILURE_WINDOW_SECONDS = 3;
const PEER_FAILURES_BEFORE_DOWN = 3;
const PEER_FAILURES_KEPT_SECONDS = 15 * 60;
const PEER_DOWN_MIN_SECONDS = 15;
const PEER_DOWN_MAX_SECONDS = 5 * 60;

export default class FederationStore {
  private storage: RedisStorage;
  private prefix = "federation";

  constructor(storage: RedisStorage) {
    this.storage = storage;
  }

  /** Serializes source snapshots across workers, including changes in the same millisecond. */
  async nextSoundboardVersion(serverGuid: string): Promise<number> {
    return Number(
      await this.storage.client.eval(
        `local previous = tonumber(redis.call("get", KEYS[1]) or "0")
       local version = math.max(tonumber(ARGV[1]), previous + 1)
       redis.call("set", KEYS[1], tostring(version), "EX", 2592000)
       return version`,
        { keys: [`${this.prefix}:soundboard:source:${serverGuid}`], arguments: [String(Date.now())] },
      ),
    );
  }

  /** Count a change to a server we own, so snapshots built before it are not reused. */
  async bumpServerRevision(serverId: number): Promise<void> {
    const key = `${this.prefix}:server:revision:${serverId}`;
    await this.storage.client
      .multi()
      .incr(key)
      .expire(key, 7 * 24 * 60 * 60)
      .exec();
  }

  /** How many changes a server we own has had, as counted by {@link bumpServerRevision}. */
  async serverRevision(serverId: number): Promise<number> {
    return Number((await this.storage.client.get(`${this.prefix}:server:revision:${serverId}`)) ?? 0);
  }

  /** The version a server's soundboard is at now; only a change moves it on. */
  async soundboardVersion(serverGuid: string): Promise<number> {
    const current = await this.storage.client.get(`${this.prefix}:soundboard:source:${serverGuid}`);
    return current ? Number(current) : this.nextSoundboardVersion(serverGuid);
  }

  /** Another instance's soundboard as last synced here, ready to serve, and the version it was at. */
  async receivedSoundboard(serverGuid: string): Promise<IReceivedSoundboard | null> {
    const value = await this.storage.client.get(`${this.prefix}:soundboard:synced:${serverGuid}`);
    return value ? JSON.parse(value) : null;
  }

  /** Called under the server soundboard lock so delayed responses and events cannot replace newer state. */
  async rememberReceivedSoundboard(serverGuid: string, received: IReceivedSoundboard): Promise<void> {
    // a month unrefreshed and it is synced again on next open, should a change have gone missing
    await this.storage.client.set(`${this.prefix}:soundboard:synced:${serverGuid}`, JSON.stringify(received), {
      EX: 30 * 24 * 60 * 60,
    });
  }

  /** Unchanged snapshots retain their version; a cold cache starts from the current time. */
  async reactionSnapshotVersion(messageGuid: string, fingerprint: string): Promise<number> {
    return Number(
      await this.storage.client.eval(
        `local previous = tonumber(redis.call("hget", KEYS[1], "version") or "0")
         local version = previous
         if redis.call("hget", KEYS[1], "fingerprint") ~= ARGV[1] then
           version = math.max(tonumber(ARGV[2]), previous + 1)
         end
         redis.call("hset", KEYS[1], "version", tostring(version), "fingerprint", ARGV[1])
         redis.call("expire", KEYS[1], ARGV[3])
         return version`,
        {
          keys: [`${this.prefix}:reactions:source:${messageGuid}`],
          arguments: [fingerprint, String(Date.now()), String(REACTION_CACHE_SECONDS)],
        },
      ),
    );
  }

  async reactionSyncState(messageGuid: string): Promise<IReactionSyncState | null> {
    const stored = await this.storage.client.get(`${this.prefix}:reactions:received:${messageGuid}`);
    return stored ? JSON.parse(stored) : null;
  }

  async rememberReactionSyncState(messageGuid: string, state: IReactionSyncState): Promise<void> {
    await this.storage.client.set(`${this.prefix}:reactions:received:${messageGuid}`, JSON.stringify(state), {
      EX: REACTION_CACHE_SECONDS,
    });
  }

  /** Latest presence event applied for one remote user, independent of profile versions. */
  async presenceVersion(userGuid: string): Promise<number> {
    return Number(await this.storage.client.get(`${this.prefix}:presence:version:${userGuid}`)) || 0;
  }

  async rememberPresenceVersion(userGuid: string, version: number): Promise<void> {
    await this.storage.client.set(`${this.prefix}:presence:version:${userGuid}`, String(version), { EX: 24 * 60 * 60 });
  }

  async presenceReceivedAt(userGuid: string): Promise<number> {
    return Number(await this.storage.client.get(`${this.prefix}:presence:received:${userGuid}`)) || 0;
  }

  async rememberPresenceReceivedAt(userGuid: string, receivedAt = Date.now()): Promise<void> {
    await this.storage.client.set(`${this.prefix}:presence:received:${userGuid}`, String(receivedAt), {
      EX: 24 * 60 * 60,
    });
  }

  /** Strictly increasing source timestamps, including simultaneous mobile/desktop events on different workers. */
  async nextPresenceVersion(userGuid: string): Promise<number> {
    return Number(
      await this.storage.client.eval(
        `local previous = tonumber(redis.call("get", KEYS[1]) or "0")
       local version = math.max(tonumber(ARGV[1]), previous + 1)
       redis.call("set", KEYS[1], tostring(version), "EX", 86400)
       return version`,
        { keys: [`${this.prefix}:presence:source-version:${userGuid}`], arguments: [String(Date.now())] },
      ),
    );
  }

  /**
   * The statuses someone from elsewhere shows some of our users instead of
   * their own, as their home instance last said: viewer id -> status. Kept
   * both ways, so a broadcast of their status and a response to one viewer
   * can each find theirs at once.
   */
  async setRemoteMasks(userId: number, masks: Map<number, string>): Promise<number[]> {
    const byKey = `${this.prefix}:masks:by:${userId}`;
    const before = new Map<number, string>(
      Object.entries(await this.storage.client.hGetAll(byKey)).map(([viewerId, status]) => [Number(viewerId), status]),
    );
    const changed: number[] = [];
    const multi = this.storage.client.multi();
    for (const viewerId of before.keys()) {
      if (masks.has(viewerId)) continue;
      multi.hDel(`${this.prefix}:masks:for:${viewerId}`, String(userId));
      changed.push(viewerId);
    }
    multi.del(byKey);
    for (const [viewerId, status] of masks) {
      const forKey = `${this.prefix}:masks:for:${viewerId}`;
      multi.hSet(forKey, String(userId), status);
      multi.expire(forKey, REMOTE_MASK_SECONDS);
      multi.hSet(byKey, String(viewerId), status);
      if (before.get(viewerId) !== status) changed.push(viewerId);
    }
    if (masks.size) multi.expire(byKey, REMOTE_MASK_SECONDS);
    await multi.exec();
    return changed;
  }

  /** What someone from elsewhere shows each of our users they mask their status from. */
  async getRemoteMasksBy(userId: number): Promise<Map<number, string>> {
    const held = await this.storage.client.hGetAll(`${this.prefix}:masks:by:${userId}`);
    return new Map(Object.entries(held).map(([viewerId, status]) => [Number(viewerId), status]));
  }

  /** Who from elsewhere masks their status from one of our users, and what they show instead. */
  async getRemoteMasksFor(viewerId: number): Promise<Map<number, string>> {
    const held = await this.storage.client.hGetAll(`${this.prefix}:masks:for:${viewerId}`);
    return new Map(Object.entries(held).map(([userId, status]) => [Number(userId), status]));
  }

  /** Mark an inbox activity as seen. False if it already was: a retry or a replay. */
  async claimActivity(activityId: string, ttlSeconds = 7 * 24 * 60 * 60): Promise<boolean> {
    const result = await this.storage.client.set(`${this.prefix}:activity:${activityId}`, "1", {
      NX: true,
      EX: ttlSeconds,
    });
    return result === "OK";
  }

  /** Forget an activity again, when it was claimed but could not be queued. */
  async releaseActivity(activityId: string): Promise<void> {
    await this.storage.client.del(`${this.prefix}:activity:${activityId}`);
  }

  /**
   * Remember that a copy (a message, server or conversation) was deleted, so an
   * event about it that was sent before the deletion but arrives after can't
   * bring it back.
   */
  async tombstone(guid: string): Promise<void> {
    await this.storage.client.set(`${this.prefix}:tomb:${guid}`, "1", { EX: TOMBSTONE_SECONDS });
  }

  async isTombstoned(guid: string): Promise<boolean> {
    return (await this.storage.client.exists(`${this.prefix}:tomb:${guid}`)) === 1;
  }

  /** It is back for real: its owner answered one of our own requests with it. */
  async clearTombstone(guid: string): Promise<void> {
    await this.storage.client.del(`${this.prefix}:tomb:${guid}`);
  }

  /** Keep an inbox activity that failed every retry, newest first, for an admin to look at. */
  async setAside(job: object, reason: string): Promise<void> {
    const key = `${this.prefix}:inbox:failed`;
    await this.storage.client.lPush(key, JSON.stringify({ ...job, reason, failedAt: new Date().toISOString() }));
    await this.storage.client.lTrim(key, 0, SET_ASIDE_LIMIT - 1);
  }

  async setAsideCount(): Promise<number> {
    return this.storage.client.lLen(`${this.prefix}:inbox:failed`);
  }

  /** Keep a verified event from an instance an admin hasn't approved, oldest first. */
  async hold(domain: string, activities: object[]): Promise<void> {
    if (!activities.length) return;
    const key = `${this.prefix}:held:${domain}`;
    await this.storage.client.rPush(
      key,
      activities.map((activity) => JSON.stringify(activity)),
    );
    await this.storage.client.lTrim(key, -HELD_LIMIT, -1);
  }

  async heldCount(domain: string): Promise<number> {
    return this.storage.client.lLen(`${this.prefix}:held:${domain}`);
  }

  /** Everything held for an instance, oldest first, and forget it. */
  async takeHeld(domain: string): Promise<unknown[]> {
    return this.take(`${this.prefix}:held:${domain}`);
  }

  /**
   * Keep a delivery to an instance waiting for approval, to send once it is
   * approved. Bounded: up to PARKED_LIMIT, newest kept, and dropped altogether
   * after PARKED_SECONDS with nothing new parked. What is lost is not lost for
   * good: once approved, its copies of our servers and conversations are
   * refreshed from us (FederationMaintenance), latest messages included.
   */
  async park(domain: string, job: object): Promise<unknown[]> {
    const key = `${this.prefix}:parked:${domain}`;
    const [length] = (await this.storage.client
      .multi()
      .rPush(key, JSON.stringify(job))
      .expire(key, PARKED_SECONDS)
      .exec()) as unknown as [number];
    if (length <= PARKED_LIMIT) return [];
    // full: the oldest go, and whoever sent them is told (FederationDelivery)
    const dropped = (await this.storage.client.lPopCount(key, length - PARKED_LIMIT)) ?? [];
    return dropped.flatMap((entry) => {
      try {
        return [JSON.parse(entry)];
      } catch {
        return [];
      }
    });
  }

  async parkedCount(domain: string): Promise<number> {
    return this.storage.client.lLen(`${this.prefix}:parked:${domain}`);
  }

  /** Every delivery parked for an instance, oldest first, and forget them. */
  async takeParked(domain: string): Promise<unknown[]> {
    return this.take(`${this.prefix}:parked:${domain}`);
  }

  /** Read a whole list and delete it in one step, so two processes never both take it. */
  private async take(key: string): Promise<unknown[]> {
    const [entries] = (await this.storage.client.multi().lRange(key, 0, -1).del(key).exec()) as unknown as [string[]];
    return (entries ?? []).flatMap((entry) => {
      try {
        return [JSON.parse(entry)];
      } catch {
        return [];
      }
    });
  }

  /**
   * The GUID for a message a client sent with this nonce: the one it was
   * given the first time, or `minted` if this is the first time.
   */
  async messageGuidFor(userId: number, nonce: string, minted: string): Promise<string> {
    const key = `${this.prefix}:nonce:${userId}:${nonce}`;
    if ((await this.storage.client.set(key, minted, { NX: true, EX: NONCE_SECONDS })) === "OK") return minted;
    return (await this.storage.client.get(key)) ?? minted;
  }

  async rememberMinted(guid: string, message: IMintedMessage): Promise<void> {
    await this.storage.client.set(`${this.prefix}:minted:${guid}`, JSON.stringify(message), { EX: MINTED_SECONDS });
  }

  async mintedMessage(guid: string): Promise<IMintedMessage | null> {
    const stored = await this.storage.client.get(`${this.prefix}:minted:${guid}`);
    try {
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  }

  /** Remember for a while that something couldn't be had, so it isn't tried again at once. */
  async markMiss(key: string, seconds: number): Promise<void> {
    await this.storage.client.set(`${this.prefix}:miss:${key}`, "1", { EX: seconds });
  }

  async isMissed(key: string): Promise<boolean> {
    return (await this.storage.client.exists(`${this.prefix}:miss:${key}`)) === 1;
  }

  /** We sent `domain` a request signed as one of our users, so it may look them up for a while. */
  async markIntroduced(domain: string, userGuid: string, seconds: number): Promise<void> {
    await this.storage.client.set(`${this.prefix}:introduced:${domain}:${userGuid}`, "1", { EX: seconds });
  }

  async wasIntroduced(domain: string, userGuid: string): Promise<boolean> {
    return (await this.storage.client.exists(`${this.prefix}:introduced:${domain}:${userGuid}`)) === 1;
  }

  async isPeerDown(domain: string): Promise<boolean> {
    return (await this.storage.client.exists(`${this.prefix}:peer-down:${domain}`)) === 1;
  }

  /**
   * Count a failed connection to another instance, and from the third in a row
   * leave it alone, for longer each time. Requests failing together count once,
   * so a burst from one short outage doesn't go straight to the longest wait.
   */
  async peerFailed(domain: string): Promise<void> {
    if (!(await this.throttle(`peer-failure:${domain}`, PEER_FAILURE_WINDOW_SECONDS))) return;
    const key = `${this.prefix}:peer-failures:${domain}`;
    const failures = await this.storage.client.incr(key);
    await this.storage.client.expire(key, PEER_FAILURES_KEPT_SECONDS);
    if (failures < PEER_FAILURES_BEFORE_DOWN) return;
    const seconds = Math.min(
      PEER_DOWN_MAX_SECONDS,
      PEER_DOWN_MIN_SECONDS * 2 ** (failures - PEER_FAILURES_BEFORE_DOWN),
    );
    await this.storage.client.set(`${this.prefix}:peer-down:${domain}`, "1", { EX: seconds });
  }

  async peerAnswered(domain: string): Promise<void> {
    await this.storage.client.del([`${this.prefix}:peer-failures:${domain}`, `${this.prefix}:peer-down:${domain}`]);
  }

  /** Where the first delivery of something stands at one instance; see FederationDelivery. */
  async setDelivery(
    kind: FederationDeliveryKind,
    id: number,
    domain: string,
    entry: { state: FederationDeliveryState; at: number },
  ): Promise<void> {
    const key = `${this.prefix}:delivery:${kind}:${id}`;
    await this.storage.client.multi().hSet(key, domain, JSON.stringify(entry)).expire(key, DELIVERY_SECONDS).exec();
  }

  async removeDelivery(kind: FederationDeliveryKind, id: number, domain: string): Promise<void> {
    await this.storage.client.hDel(`${this.prefix}:delivery:${kind}:${id}`, domain);
  }

  /** Where each of these things stands, by id and then instance; ids with nothing kept are left out. */
  async getDeliveries(
    kind: FederationDeliveryKind,
    ids: number[],
  ): Promise<Map<number, Record<string, { state: FederationDeliveryState; at: number }>>> {
    const found = new Map<number, Record<string, { state: FederationDeliveryState; at: number }>>();
    if (!ids.length) return found;
    const multi = this.storage.client.multi();
    for (const id of ids) multi.hGetAll(`${this.prefix}:delivery:${kind}:${id}`);
    const replies = (await multi.exec()) as unknown as Record<string, string>[];
    ids.forEach((id, index) => {
      const entries: Record<string, { state: FederationDeliveryState; at: number }> = {};
      for (const [domain, value] of Object.entries(replies[index] ?? {})) {
        const entry = parseJson<{ state: FederationDeliveryState; at: number }>(value);
        if (entry) entries[domain] = entry;
      }
      if (Object.keys(entries).length) found.set(id, entries);
    });
    return found;
  }

  /**
   * Deliveries to an instance that had trouble, by key, until they arrive or an
   * admin dismisses them. Kept as long as what waits for the instance is.
   */
  async getIssue(domain: string, key: string): Promise<IDeliveryIssue | null> {
    const value = await this.storage.client.hGet(`${this.prefix}:issues:${domain}`, key);
    return value ? parseJson<IDeliveryIssue>(value) : null;
  }

  async setIssue(domain: string, issue: IDeliveryIssue): Promise<void> {
    const hash = `${this.prefix}:issues:${domain}`;
    await this.storage.client.multi().hSet(hash, issue.key, JSON.stringify(issue)).expire(hash, PARKED_SECONDS).exec();
  }

  /** Every delivery with trouble at an instance, in no order. */
  async listIssues(domain: string): Promise<IDeliveryIssue[]> {
    const values = Object.values(await this.storage.client.hGetAll(`${this.prefix}:issues:${domain}`));
    return values.flatMap((value) => parseJson<IDeliveryIssue>(value) ?? []);
  }

  async countIssues(domain: string): Promise<number> {
    return this.storage.client.hLen(`${this.prefix}:issues:${domain}`);
  }

  /** Forget these deliveries' trouble; answers how many there were. */
  async removeIssues(domain: string, keys: string[]): Promise<number> {
    if (!keys.length) return 0;
    return this.storage.client.hDel(`${this.prefix}:issues:${domain}`, keys);
  }

  async dropIssues(domain: string): Promise<void> {
    await this.storage.client.del(`${this.prefix}:issues:${domain}`);
  }

  /**
   * When the current run of failures to reach an instance began: this one, if
   * nothing failed lately. A run ends when something gets through
   * (`clearFailing`) or nothing fails for a while.
   */
  async failingSince(instanceId: number): Promise<number> {
    const key = `${this.prefix}:failing-since:${instanceId}`;
    const [, , since] = (await this.storage.client
      .multi()
      .set(key, String(Date.now()), { NX: true })
      .expire(key, FAILING_RUN_GAP_SECONDS)
      .get(key)
      .exec()) as unknown as [unknown, unknown, string | null];
    return Number(since) || Date.now();
  }

  async clearFailing(instanceId: number): Promise<void> {
    await this.storage.client.del(`${this.prefix}:failing-since:${instanceId}`);
  }

  // ==================== Waiting for an instance to answer ====================

  /**
   * Name a retry that is waiting out its backoff, so it can be run the moment
   * its instance answers. Each job is run early once only: one that failed
   * again after that waits like any other, or an instance that answers while
   * dropping what is sent would have every delivery use up its retries at once.
   */
  async noteRetrying(domain: string, ref: string): Promise<void> {
    if (await this.storage.client.sIsMember(`${this.prefix}:retried-early:${domain}`, ref)) return;
    const key = `${this.prefix}:retrying:${domain}`;
    await this.storage.client.multi().sAdd(key, ref).expire(key, RETRYING_SECONDS).exec();
  }

  /** Every retry named as waiting for an instance, to run now; none of them is named again. */
  async takeRetrying(domain: string): Promise<string[]> {
    const key = `${this.prefix}:retrying:${domain}`;
    const [refs] = (await this.storage.client.multi().sMembers(key).del(key).exec()) as unknown as [string[]];
    if (!refs?.length) return [];
    const early = `${this.prefix}:retried-early:${domain}`;
    await this.storage.client.multi().sAdd(early, refs).expire(early, RETRYING_SECONDS).exec();
    return refs;
  }

  /**
   * What waits for an instance, in one round trip: asked every time it
   * answers. `endFailingRun` ends its run of failures in the same trip
   * (`clearFailing`), for an answer to something sent.
   */
  async waitingFor(domain: string, options: { endFailingRun?: number } = {}): Promise<IWaitingFor> {
    const multi = this.storage.client
      .multi()
      .lLen(`${this.prefix}:parked:${domain}`)
      .sCard(`${this.prefix}:retrying:${domain}`)
      .sCard(`${this.prefix}:outgoing:domain:${domain}`)
      .exists(`${this.prefix}:peer-down:${domain}`);
    if (options.endFailingRun) multi.del(`${this.prefix}:failing-since:${options.endFailingRun}`);
    const [parked, retrying, held, down] = (await multi.exec()) as unknown as [number, number, number, number];
    return { parked: Number(parked), retrying: Number(retrying), held: Number(held), down: Number(down) === 1 };
  }

  /**
   * Have an instance checked soon, unless a check of it is already due: it
   * just failed, or something waits for it. How soon grows with the checks
   * made since it last worked, so one that keeps failing isn't hammered.
   */
  async armProbe(domain: string): Promise<void> {
    const tries = Number(await this.storage.client.hGet(`${this.prefix}:probe:tries`, domain)) || 0;
    await this.storage.client.zAdd(
      `${this.prefix}:probe`,
      { score: Date.now() + probeDelayMs(tries), value: domain },
      { condition: "NX" },
    );
  }

  /** The instances whose check is due, each claimed so that no other process checks it too. */
  async claimDueProbes(now = Date.now(), limit = 20): Promise<string[]> {
    return (await this.storage.client.eval(CLAIM_DUE_PROBES, {
      keys: [`${this.prefix}:probe`],
      arguments: [String(now), String(limit), String(now + PROBE_CLAIM_MS)],
    })) as string[];
  }

  /**
   * A check was made: count it, and look again later, unless the schedule was
   * cleared meanwhile. `maxMs` is the longest wait between checks.
   */
  async rescheduleProbe(domain: string, maxMs?: number): Promise<number> {
    const tries = Number(await this.storage.client.hIncrBy(`${this.prefix}:probe:tries`, domain, 1));
    const at = Date.now() + probeDelayMs(tries, maxMs);
    await this.storage.client.zAdd(`${this.prefix}:probe`, { score: at, value: domain }, { condition: "XX" });
    return at;
  }

  /** When an instance is checked next, for telling admins when what waits for it is tried. */
  async nextProbeAt(domain: string): Promise<number | null> {
    const at = await this.storage.client.zScore(`${this.prefix}:probe`, domain);
    return at === null || at === undefined ? null : Number(at);
  }

  /** Stop checking an instance: nothing waits for it, or it is left to the slower checks of unreachable ones. */
  async clearProbe(domain: string, options: { keepTries?: boolean } = {}): Promise<void> {
    const multi = this.storage.client.multi().zRem(`${this.prefix}:probe`, domain);
    if (!options.keepTries) multi.hDel(`${this.prefix}:probe:tries`, domain);
    await multi.exec();
  }

  // ==================== Messages held for channels elsewhere ====================

  private heldKey(guid: string): string {
    return `${this.prefix}:outgoing:message:${guid}`;
  }

  /** Keep, or keep again as it now is, a message held for a channel elsewhere. */
  async putHeld(held: IHeldMessage): Promise<void> {
    const queued = held.state === "queued";
    // one that failed stays a while for its sender; one waiting, until it is given up on and that while after
    const seconds = Math.max(1, Math.ceil((held.expiresAt - Date.now()) / 1000)) + HELD_FAILED_SECONDS;
    const multi = this.storage.client
      .multi()
      .set(this.heldKey(held.guid), JSON.stringify(held), { EX: queued ? seconds : HELD_FAILED_SECONDS })
      .zAdd(`${this.prefix}:outgoing:channel:${held.channelId}`, { score: held.queuedAt, value: held.guid })
      .expire(`${this.prefix}:outgoing:channel:${held.channelId}`, seconds);
    if (queued) {
      multi
        .zAdd(`${this.prefix}:outgoing:expiry`, { score: held.expiresAt, value: held.guid })
        .sAdd(`${this.prefix}:outgoing:domain:${held.domain}`, String(held.channelId))
        .expire(`${this.prefix}:outgoing:domain:${held.domain}`, seconds);
    } else {
      multi.zRem(`${this.prefix}:outgoing:expiry`, held.guid);
    }
    await multi.exec();
  }

  async getHeld(guid: string): Promise<IHeldMessage | null> {
    const value = await this.storage.client.get(this.heldKey(guid));
    return value ? parseJson<IHeldMessage>(value) : null;
  }

  /** What is held for a channel, in the order it was written. */
  async heldInChannel(channelId: number): Promise<IHeldMessage[]> {
    const key = `${this.prefix}:outgoing:channel:${channelId}`;
    const guids = await this.storage.client.zRange(key, 0, -1);
    if (!guids.length) return [];
    const values = await this.storage.client.mGet(guids.map((guid) => this.heldKey(guid)));
    const held: IHeldMessage[] = [];
    const gone: string[] = [];
    values.forEach((value, index) => {
      const entry = value ? parseJson<IHeldMessage>(value) : null;
      if (entry) held.push(entry);
      else gone.push(guids[index]);
    });
    if (gone.length) await this.storage.client.zRem(key, gone);
    return held;
  }

  /** Forget a held message: it was sent, or its sender discarded it. */
  async removeHeld(held: Pick<IHeldMessage, "guid" | "channelId">): Promise<void> {
    await this.storage.client
      .multi()
      .del(this.heldKey(held.guid))
      .zRem(`${this.prefix}:outgoing:channel:${held.channelId}`, held.guid)
      .zRem(`${this.prefix}:outgoing:expiry`, held.guid)
      .exec();
  }

  /** The channels with something held for an instance. */
  async heldChannels(domain: string): Promise<number[]> {
    return (await this.storage.client.sMembers(`${this.prefix}:outgoing:domain:${domain}`)).map(Number);
  }

  /** Nothing waits for this channel any more. */
  async releaseHeldChannel(domain: string, channelId: number): Promise<void> {
    await this.storage.client.sRem(`${this.prefix}:outgoing:domain:${domain}`, String(channelId));
  }

  /** Held messages past the time they are given up on. */
  async expiredHeld(now = Date.now(), limit = 100): Promise<string[]> {
    return this.storage.client.zRangeByScore(`${this.prefix}:outgoing:expiry`, 0, now, {
      LIMIT: { offset: 0, count: limit },
    });
  }

  /** One that is past its time but no longer kept: nothing left to give up on. */
  async forgetExpiry(guid: string): Promise<void> {
    await this.storage.client.zRem(`${this.prefix}:outgoing:expiry`, guid);
  }

  /** Let a throttled key be claimed again at once: what it stood for didn't happen. */
  async releaseThrottle(key: string): Promise<void> {
    await this.storage.client.del(`${this.prefix}:throttle:${key}`);
  }

  /** True at most once per `seconds` for the same key. */
  async throttle(key: string, seconds: number): Promise<boolean> {
    const result = await this.storage.client.set(`${this.prefix}:throttle:${key}`, "1", { NX: true, EX: seconds });
    return result === "OK";
  }
}
