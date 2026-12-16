import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  ChannelType,
  activityMessageSize,
  hasChannelPermission,
  MAX_ACTIVITIES,
  MAX_ACTIVITY_DESCRIPTION_LENGTH,
  MAX_ACTIVITY_MESSAGE_BYTES,
  MAX_ACTIVITY_NAME_LENGTH,
  MAX_ACTIVITY_URL_LENGTH,
  SocketEventType,
  type IActivity,
  type IActivitySession,
  type IErrorCode,
  type IPackagedActivity,
} from "@refract-chat/sdk";

import database from "../../models";
import storage from "../redis/redis";
import { BASE_URL, isDevelopment } from "../lib/const";
import PermissionService from "./permission";
import SocketService from "./socket";

const { Activity, Channel } = database;

/** an activity's details were not acceptable; the message says why, for the admin */
export class ActivityValidationError extends Error {}

/** said to someone who may not close an activity for everyone */
export const ACTIVITY_END_REFUSAL =
  "Only whoever started it, or someone who can move members here, can end it for everyone.";

/** how long another instance's activity page stays allowed in our pages' frames after it was last seen */
const FEDERATED_ORIGIN_DAYS = 30;
/** and how many of those origins are kept: more than any set of instances has activities */
const MAX_FEDERATED_ORIGINS = 100;
const FEDERATED_ORIGINS_KEY = "activity_frame_origins";

// required when used: it reaches back here for the calls it hosts
const federated = () =>
  require("../federation/activities").default as typeof import("../federation/activities").default;

/** what a session request could not do, as the API answers it */
export type ActivityRefusal = { code: IErrorCode; status: number; message?: string };

/**
 * The activities packaged with Refract, served at /activities: a folder each,
 * with index.html and activity.json, beside refract-activity.js, the page
 * side of the activity API they import.
 */
export const PACKAGED_ACTIVITIES_DIR = path.join(__dirname, "../../public/activities");

// a page served from the viewer's own machine, while building one
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// how long the catalog's origins are trusted for the frame-src before being read again
const FRAME_ORIGINS_TTL_MS = 60_000;

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Activities: the instance's catalog of web apps, and the one open in each call.
 *
 * The catalog is in the database and managed by instance admins. A call's
 * session is in Redis, next to who is in the call: whoever is in the call can
 * open, join and leave it, and it ends when its last person leaves it or the
 * call ends. Messages between the copies people have open go through relay,
 * only ever to others in the same session.
 */
export default class ActivityService {
  static transform(activity: any): IActivity {
    const plain = typeof activity?.toJSON === "function" ? activity.toJSON() : activity;
    return {
      id: plain.id,
      name: plain.name,
      url: plain.url,
      description: plain.description ?? null,
      revision: plain.revision ?? 0,
      createdAt: new Date(plain.createdAt).toISOString(),
      updatedAt: new Date(plain.updatedAt).toISOString(),
    };
  }

  static async list(): Promise<IActivity[]> {
    const rows = await Activity.findAll({
      order: [
        ["name", "ASC"],
        ["id", "ASC"],
      ],
    });
    return rows.map((row) => ActivityService.transform(row));
  }

  static async getById(activityId: number): Promise<IActivity | null> {
    const row = await Activity.findByPk(activityId);
    return row ? ActivityService.transform(row) : null;
  }

  /**
   * An activity's address, checked and tidied: https, with no credentials in
   * it, and never on the instance's own origin - the frame is sandboxed with
   * its own origin's rights, and on Refract's that would be Refract's. A page
   * on this machine over plain http is allowed while developing.
   */
  static async checkUrl(value: unknown): Promise<string> {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text || text.length > MAX_ACTIVITY_URL_LENGTH) {
      throw new ActivityValidationError("Give the address of the activity's page.");
    }
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw new ActivityValidationError("That is not a web address. It should start with https://");
    }
    const loopback = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
    if (url.protocol !== "https:" && !(loopback && isDevelopment())) {
      throw new ActivityValidationError(
        loopback
          ? "A page on this machine over http is only allowed on a development instance."
          : "An activity's address must start with https://",
      );
    }
    if (url.username || url.password) {
      throw new ActivityValidationError("Leave the username and password out of the address.");
    }
    url.hash = "";
    // on the instance's own site, only what is packaged with it: the app frames
    // those without its rights, and anything else there could be the app itself
    if (BASE_URL && new URL(BASE_URL).origin === url.origin) {
      const packaged = await ActivityService.packaged();
      if (!packaged.some((activity) => activity.url === url.toString())) {
        throw new ActivityValidationError(
          "An activity on this instance's own site must be one packaged with Refract. Install it from the list.",
        );
      }
    }
    return url.toString();
  }

  // ==================== Packaged with Refract ====================

  /**
   * The activities packaged with Refract, each a folder with an activity.json
   * naming it, and the address the instance serves it at. None without
   * BASE_URL, as that address is on the instance's own site.
   */
  static async packaged(): Promise<IPackagedActivity[]> {
    if (!BASE_URL) return [];
    const folders = await readdir(PACKAGED_ACTIVITIES_DIR, { withFileTypes: true }).catch(() => []);
    const found: IPackagedActivity[] = [];
    for (const folder of folders) {
      if (!folder.isDirectory()) continue;
      try {
        const manifest = JSON.parse(
          await readFile(path.join(PACKAGED_ACTIVITIES_DIR, folder.name, "activity.json"), "utf8"),
        );
        found.push({
          id: folder.name,
          name: String(manifest.name),
          description: typeof manifest.description === "string" ? manifest.description : null,
          url: new URL(`/activities/${folder.name}/`, BASE_URL).toString(),
        });
      } catch {
        // a folder without a readable activity.json is not an activity
      }
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** a whole activity, or the parts of one being changed */
  static async checkInput(input: unknown, partial: boolean) {
    if (!object(input)) throw new ActivityValidationError("Describe the activity.");
    const values: { name?: string; url?: string; description?: string | null } = {};
    if (!partial || "name" in input) {
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (!name || name.length > MAX_ACTIVITY_NAME_LENGTH) {
        throw new ActivityValidationError(
          `Give the activity a name of at most ${MAX_ACTIVITY_NAME_LENGTH} characters.`,
        );
      }
      values.name = name;
    }
    if (!partial || "url" in input) values.url = await ActivityService.checkUrl(input.url);
    if ("description" in input) {
      if (input.description !== null && typeof input.description !== "string") {
        throw new ActivityValidationError("The description should be text.");
      }
      const description = input.description?.trim() || null;
      if (description && description.length > MAX_ACTIVITY_DESCRIPTION_LENGTH) {
        throw new ActivityValidationError(
          `Keep the description to ${MAX_ACTIVITY_DESCRIPTION_LENGTH} characters or fewer.`,
        );
      }
      values.description = description;
    }
    return values;
  }

  static async create(input: unknown, actorId: number): Promise<IActivity> {
    const values = await ActivityService.checkInput(input, false);
    if ((await Activity.count()) >= MAX_ACTIVITIES) {
      throw new ActivityValidationError(`An instance can have at most ${MAX_ACTIVITIES} activities.`);
    }
    const row = await Activity.create({ ...values, createdBy: actorId });
    await ActivityService.refreshFrameOrigins();
    return ActivityService.transform(row);
  }

  /** null when there is no such activity; calls with it open move to the changed page */
  static async update(activityId: number, input: unknown): Promise<IActivity | null> {
    const row = await Activity.findByPk(activityId);
    if (!row) return null;
    await row.update(await ActivityService.checkInput(input, true));
    await ActivityService.refreshFrameOrigins();
    const activity = ActivityService.transform(row);
    await ActivityService.moveSessions(activity);
    return activity;
  }

  /**
   * After its page changed - a push to its repository, say - every copy open
   * in a call loads it again, and anyone opening it afterwards gets the latest:
   * the page loads at an address of its own for each refresh (activityPageUrl),
   * which no cache holds, and refract-activity.js then checks the files it
   * loaded. Null when there is no such activity.
   */
  static async refresh(activityId: number): Promise<IActivity | null> {
    const row = await Activity.findByPk(activityId);
    if (!row) return null;
    await row.increment("revision");
    await row.reload();
    const activity = ActivityService.transform(row);
    await ActivityService.moveSessions(activity);
    return activity;
  }

  /** calls with an activity open have its page as it is now */
  private static async moveSessions(activity: IActivity) {
    for (const session of await storage.activitySession.list()) {
      // a call another instance hosts has its own catalog's activity open, whatever its id
      if (session.instance || session.activity.id !== activity.id) continue;
      const updated = { ...session, activity };
      await storage.activitySession.save(updated);
      await ActivityService.announce(session.channelId, updated);
    }
  }

  /** false when there is no such activity; calls with it open close it */
  static async remove(activityId: number): Promise<boolean> {
    const row = await Activity.findByPk(activityId);
    if (!row) return false;
    await row.destroy();
    await ActivityService.refreshFrameOrigins();
    for (const session of await storage.activitySession.list()) {
      if (!session.instance && session.activity.id === activityId) await ActivityService.end(session.channelId);
    }
    return true;
  }

  // ==================== The CSP's frame-src ====================

  private static frameOrigins: { origins: string[]; readAt: number } | null = null;
  private static readingFrameOrigins: Promise<void> | null = null;

  /**
   * The origins activity frames may load from, for the page's CSP. Answered
   * from memory so the header costs nothing; a stale list is read again in
   * the background, and a change made here is read at once.
   */
  static cachedFrameOrigins(): string[] {
    const cached = ActivityService.frameOrigins;
    if (!cached || Date.now() - cached.readAt > FRAME_ORIGINS_TTL_MS) void ActivityService.refreshFrameOrigins();
    return cached?.origins ?? [];
  }

  static async refreshFrameOrigins(): Promise<void> {
    ActivityService.readingFrameOrigins ??= (async () => {
      try {
        const rows = await Activity.findAll({ attributes: ["url"] });
        // packaged activities are on the instance's own site, which 'self' already allows
        const own = BASE_URL ? new URL(BASE_URL).origin : null;
        const origins = new Set<string>();
        for (const row of rows) {
          try {
            const origin = new URL(row.url).origin;
            if (origin !== own) origins.add(origin);
          } catch {
            // saved before it was checked; such a page cannot be framed
          }
        }
        // and the pages of activities open in calls our people joined on other instances
        for (const origin of await ActivityService.federatedFrameOrigins()) if (origin !== own) origins.add(origin);
        ActivityService.frameOrigins = { origins: [...origins].sort(), readAt: Date.now() };
      } catch {
        // the database being away keeps the last list rather than an empty one
      } finally {
        ActivityService.readingFrameOrigins = null;
      }
    })();
    return ActivityService.readingFrameOrigins;
  }

  private static async federatedFrameOrigins(): Promise<string[]> {
    try {
      const since = Date.now() - FEDERATED_ORIGIN_DAYS * 24 * 60 * 60 * 1000;
      return await storage.client.zRangeByScore(FEDERATED_ORIGINS_KEY, since, "+inf");
    } catch {
      return [];
    }
  }

  /**
   * An activity of another instance's is, or may soon be, open in a call
   * someone here is in: have the policy our pages are served with allow its
   * page in a frame. The page runs sandboxed, as any activity's does; only
   * instances this one federates with are ever taken at their word for one.
   * A page already open keeps the policy it was served, and has to be loaded
   * again to show an origin it has not seen before.
   */
  static async allowFrameOrigin(address: string): Promise<void> {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return;
    }
    const loopback = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
    if (url.protocol !== "https:" && !(loopback && isDevelopment())) return;
    const known = ActivityService.frameOrigins?.origins.includes(url.origin);
    try {
      const now = Date.now();
      await storage.client
        .multi()
        .zAdd(FEDERATED_ORIGINS_KEY, { score: now, value: url.origin })
        .zRemRangeByScore(FEDERATED_ORIGINS_KEY, 0, now - FEDERATED_ORIGIN_DAYS * 24 * 60 * 60 * 1000)
        .zRemRangeByRank(FEDERATED_ORIGINS_KEY, 0, -(MAX_FEDERATED_ORIGINS + 1))
        .exec();
    } catch {
      // remembered for this process at least, below
    }
    if (!known) await ActivityService.refreshFrameOrigins();
  }

  // ==================== Sessions ====================

  /** whether someone is in the call in a channel, as the voice server last told us */
  static async isInCall(channelId: number, userId: number): Promise<boolean> {
    const live = await storage.channelLive.getChannelLive(channelId);
    return !!live?.users?.some((user) => user.id === userId);
  }

  /**
   * What is open in a call, with anyone who has since left the call taken
   * out of it. Nothing when the call is over or nobody has it open.
   */
  static async getSession(channelId: number): Promise<IActivitySession | null> {
    const session = await storage.activitySession.get(channelId);
    if (!session) return null;
    // a copy of what another instance's call has open: who is in it is that instance's to say
    if (session.instance) return session;
    const live = await storage.channelLive.getChannelLive(channelId);
    const inCall = new Set((live?.users ?? []).map((user) => user.id));
    const participantIds = session.participantIds.filter((userId) => inCall.has(userId));
    if (participantIds.length === 0) {
      await storage.activitySession.remove(channelId);
      return null;
    }
    if (participantIds.length === session.participantIds.length) return session;
    const pruned = { ...session, participantIds };
    await storage.activitySession.save(pruned);
    return pruned;
  }

  /** whoever started it, anyone in a private call, or someone who may move members in this channel */
  static async canEnd(session: IActivitySession, userId: number): Promise<boolean> {
    if (session.startedBy === userId) return true;
    const channel = await Channel.findByPk(session.channelId, { attributes: ["id", "type"] });
    if (channel?.type === ChannelType.PRIVATE) return true;
    return hasChannelPermission(
      await PermissionService.getUserChannelPermissions(session.channelId, userId),
      "move_members",
    );
  }

  /**
   * Open an activity in the call the user is in; they are its first
   * participant. Asking for the one already open joins it instead, and one
   * that is open can only be replaced by someone who could end it.
   */
  static async start(
    channelId: number,
    userId: number,
    activityId: number,
  ): Promise<IActivitySession | ActivityRefusal> {
    const activity = await ActivityService.getById(activityId);
    if (!activity) return { code: "activity_not_found", status: 404 };
    if (!(await ActivityService.isInCall(channelId, userId))) return { code: "not_in_call", status: 403 };

    const open = await ActivityService.getSession(channelId);
    if (open?.activity.id === activityId) return ActivityService.join(channelId, userId);
    if (open && !(await ActivityService.canEnd(open, userId))) return { code: "activity_in_progress", status: 409 };

    const session: IActivitySession = {
      id: randomUUID(),
      channelId,
      activity,
      startedBy: userId,
      startedAt: Date.now(),
      participantIds: [userId],
    };
    await storage.activitySession.save(session);
    await ActivityService.announce(channelId, session);
    return session;
  }

  static async join(channelId: number, userId: number): Promise<IActivitySession | ActivityRefusal> {
    if (!(await ActivityService.isInCall(channelId, userId))) return { code: "not_in_call", status: 403 };
    const session = await ActivityService.getSession(channelId);
    if (!session) return { code: "activity_not_found", status: 404, message: "Nothing is open in this call." };
    if (session.participantIds.includes(userId)) return session;
    const joined = { ...session, participantIds: [...session.participantIds, userId] };
    await storage.activitySession.save(joined);
    await ActivityService.announce(channelId, joined);
    return joined;
  }

  /** close it for one person; the last to leave ends it. Null when nothing is open afterwards. */
  static async leave(channelId: number, userId: number): Promise<IActivitySession | null> {
    const session = await storage.activitySession.get(channelId);
    if (!session || session.instance || !session.participantIds.includes(userId)) {
      return ActivityService.getSession(channelId);
    }
    const participantIds = session.participantIds.filter((id) => id !== userId);
    if (participantIds.length === 0) {
      await ActivityService.end(channelId);
      return null;
    }
    const left = { ...session, participantIds };
    await storage.activitySession.save(left);
    await ActivityService.announce(channelId, left);
    return left;
  }

  /** close whatever is open in a call, for everyone */
  static async end(channelId: number): Promise<void> {
    const open = await storage.activitySession.get(channelId);
    // one another instance's call has open ends when that instance says so
    if (!open || open.instance) return;
    await storage.activitySession.remove(channelId);
    await ActivityService.announce(channelId, null);
  }

  private static async announce(channelId: number, session: IActivitySession | null) {
    await SocketService.emitToChannel(channelId, SocketEventType.ACTIVITY_SESSION_UPDATED, { channelId, session });
  }

  /**
   * Pass what one person's copy sent to the others in the same session, or
   * to the ones it names. Returns why it was refused, or null once sent.
   */
  static async relay(userId: number, payload: unknown): Promise<string | null> {
    if (!object(payload)) return "Send an activity message.";
    const { channelId, sessionId, data, to } = payload;
    if (!Number.isSafeInteger(channelId) || (channelId as number) <= 0 || typeof sessionId !== "string") {
      return "Say which call's activity this is for.";
    }
    if (to !== undefined && (!Array.isArray(to) || to.length > 100 || !to.every((id) => Number.isSafeInteger(id)))) {
      return "Name who it is for by their user IDs.";
    }
    if (activityMessageSize(data) > MAX_ACTIVITY_MESSAGE_BYTES) {
      return `Activity messages must be JSON of at most ${MAX_ACTIVITY_MESSAGE_BYTES} bytes.`;
    }
    const session = await storage.activitySession.get(channelId as number);
    if (!session || session.id !== sessionId || !session.participantIds.includes(userId)) {
      return "That activity is not open for you.";
    }
    // in a call another instance hosts, it passes messages on to everyone who isn't ours
    if (session.instance) return federated().send(session, userId, data, to as number[] | undefined);
    const named = to ? new Set(to as number[]) : null;
    const recipients = session.participantIds.filter((id) => id !== userId && (!named || named.has(id)));
    // one emit for all of them: a page can send many of these, so nothing per recipient
    SocketService.emitToUsers(recipients, SocketEventType.ACTIVITY_MESSAGE, {
      channelId,
      sessionId,
      fromUserId: userId,
      data,
    });
    // and through their own instances to those in it from elsewhere
    void federated()
      .forward(session, userId, data, recipients)
      .catch(() => undefined);
    return null;
  }
}
