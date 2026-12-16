import {
  API_ERROR_MESSAGES,
  ChannelType,
  IActivity,
  IActivitySession,
  IFederatedActivityMessage,
  IFederatedActivitySession,
  IFederatedCallActivity,
  IFederationActivityRelayRequest,
  IFederationChannelActivityResponse,
  SocketEventType,
  guidInstance,
} from "@refract-chat/sdk";

import database from "../../models";
const { Channel, User } = database;

import { ApplicationError } from "../lib/applicationError";
import { takeActivityToken } from "../lib/activityRateLimit";
import { appLogger } from "../middleware/logging";
import storage from "../redis/redis";
import SocketService from "../services/socket";
import FederationAudience from "./audience";
import FederationClient from "./client";
import Outbox, { createActivity } from "./outbox";
import FederationPolicy from "./policy";
import InstanceRegistry from "./registry";
import FederationShadows from "./shadows";

// required when used: the activity service reaches back here for calls it doesn't host
const activityService = () => require("../services/activity").default as typeof import("../services/activity").default;

/** The session of a call another instance hosts, as held here: the copy, and how new the owner said it was. */
type HeldSession = IActivitySession & { remoteVersion?: number };

/** How long each instance's messages for a session gather before they are sent together. */
const RELAY_GATHER_MS = 100;
/** The most one request carries, and the most that may wait for an instance that is slow to take them. */
const RELAY_BATCH = 100;
const RELAY_BACKLOG = 400;

/**
 * Messages for one instance about one session, sent one request at a time in
 * the order they were handed over, each request carrying what gathered behind
 * the last. A page's messages are only worth having in order, so nothing here
 * is retried: what an instance didn't take is gone, as it is for someone whose
 * own connection dropped.
 */
interface RelayLine {
  waiting: { message: IFederatedActivityMessage; sent: () => void }[];
  sending: boolean;
}
const lines = new Map<string, RelayLine>();

/**
 * Activities (the web apps a call opens together) in a call another instance
 * hosts: a voice channel of a server held there.
 *
 * The instance whose call it is keeps the session, as it keeps who is in the
 * call, and its catalog is what the call opens from. Everyone joins the call
 * on its voice server, so it knows who may open what. A member from elsewhere
 * asks through their own instance:
 *
 * - reading what is open, starting, joining, leaving and ending go to the
 *   owner while they wait, under the checks it makes for its own users;
 * - every change comes back to the instances of everyone who can see the
 *   channel (`channel.activity.updated`, on the live lane), each of which
 *   keeps a copy in its own ids for its clients;
 * - what a page sends goes to the owner, which passes it on to the others'
 *   instances; each instance hands it to its own people's sockets.
 *
 * User ids are each instance's own, but every copy of a page must agree who
 * is who. So pages are given the owner's ids for everyone (`pageIds`), and
 * the app translates at the frame.
 */
export default class FederationActivities {
  /** A voice channel of a server another instance owns, whose call and activity are that instance's. */
  static elsewhere(channel: any): boolean {
    return !!channel?.instanceId && !!channel.serverId && channel.type === ChannelType.SERVER_VOICE;
  }

  // ==================== The instance whose call it is ====================

  static describeActivity(activity: IActivity): IFederatedCallActivity {
    return {
      id: activity.id,
      name: activity.name,
      url: activity.url,
      description: activity.description ?? null,
      revision: activity.revision ?? 0,
    };
  }

  /** A session of ours as other instances are told it: people by GUID, and by the id its page knows them as. */
  static async describe(session: IActivitySession): Promise<IFederatedActivitySession> {
    const guids = await FederationShadows.userGuidsById([...session.participantIds, session.startedBy]);
    return {
      id: session.id,
      activity: this.describeActivity(session.activity),
      startedByGuid: guids.get(session.startedBy) ?? null,
      startedAt: session.startedAt,
      participants: session.participantIds.flatMap((userId) => {
        const userGuid = guids.get(userId);
        return userGuid ? [{ userGuid, pageId: userId }] : [];
      }),
    };
  }

  /** What is open in a call of ours changed: the instances of everyone who can see the channel are told. */
  static async sessionChanged(channel: any, session: IActivitySession | null): Promise<void> {
    if (channel.instanceId || !channel.serverId) return;
    const domains = await FederationAudience.liveForChannelViewers(channel);
    if (!domains.length) return;
    await Outbox.publish(
      createActivity("channel.activity.updated", {
        channelGuid: channel.guid,
        session: session ? await this.describe(session) : null,
        version: Date.now(),
      }),
      domains,
    );
  }

  /** What is open in one of our calls, for a member's instance; with our catalog when it asks for that too. */
  static async answer(channel: any, withCatalog = false): Promise<IFederationChannelActivityResponse> {
    // read before the session: an update sent after this is newer than what is answered
    const version = Date.now();
    const session = await activityService().getSession(channel.id);
    return {
      session: session ? await this.describe(session) : null,
      version,
      ...(withCatalog
        ? { activities: (await activityService().list()).map((activity) => this.describeActivity(activity)) }
        : {}),
    };
  }

  // ==================== A member's instance ====================

  private static async ownerOf(channel: any) {
    const domain = guidInstance(channel.guid)!;
    FederationPolicy.assertAllowed(domain);
    return { domain, instance: await InstanceRegistry.resolve(domain) };
  }

  private static async actorGuid(userId: number): Promise<string> {
    const user = await User.findByPk(userId, { attributes: ["guid", "instanceId"] });
    if (!user || user.instanceId) {
      throw new ApplicationError("insufficient_permissions", API_ERROR_MESSAGES.insufficient_permissions, 403);
    }
    return user.guid;
  }

  /**
   * Take the owner's word for what is open in its call: keep it in our ids,
   * and return it as our clients are told it. An older word than the one held
   * changes nothing. `changed` says whether what is held is now different.
   */
  static async adopt(
    instance: any,
    channel: any,
    wire: IFederatedActivitySession | null,
    version: number,
  ): Promise<{ session: IActivitySession | null; changed: boolean }> {
    const held = (await storage.activitySession.get(channel.id)) as HeldSession | null;
    if (held?.remoteVersion && held.remoteVersion > version) return { session: this.shown(held), changed: false };
    if (!wire) {
      if (held) await storage.activitySession.remove(channel.id);
      return { session: null, changed: !!held };
    }

    const guids = [...new Set([...wire.participants.map((entry) => entry.userGuid), wire.startedByGuid ?? ""])];
    const ids = await FederationShadows.userIdsByGuid(guids.filter(Boolean));
    // the roster that names them travels on another lane, and may not have arrived
    for (const guid of guids) {
      if (!guid || ids.has(guid)) continue;
      const resolved = await FederationShadows.resolveUser(instance, guid);
      if (resolved) ids.set(guid, resolved.id);
    }
    const pageIds: Record<number, number> = {};
    const participantIds: number[] = [];
    for (const entry of wire.participants) {
      const userId = ids.get(entry.userGuid);
      if (!userId || userId in pageIds) continue;
      pageIds[userId] = entry.pageId;
      participantIds.push(userId);
    }
    const at = new Date(wire.startedAt).toISOString();
    const session: HeldSession = {
      id: wire.id,
      channelId: channel.id,
      activity: { ...wire.activity, createdAt: at, updatedAt: at },
      startedBy: (wire.startedByGuid && ids.get(wire.startedByGuid)) || 0,
      startedAt: wire.startedAt,
      participantIds,
      instance: instance.baseUrl,
      pageIds,
      remoteVersion: version,
    };
    await storage.activitySession.save(session);
    // someone here may be about to open its page: our pages' policy has to allow its frame
    await activityService().allowFrameOrigin(wire.activity.url);
    const before = held ? JSON.stringify(this.shown(held)) : null;
    return { session: this.shown(session), changed: before !== JSON.stringify(this.shown(session)) };
  }

  private static shown(held: HeldSession): IActivitySession {
    const { remoteVersion: _version, ...session } = held;
    return session;
  }

  /** What is open in a call elsewhere, asked of its owner; what we last held of it if the owner can't be asked. */
  static async read(
    channel: any,
    userId: number,
    options: { catalog?: boolean } = {},
  ): Promise<{ session: IActivitySession | null; activities: IActivity[] | null; instance: string }> {
    const { domain, instance } = await this.ownerOf(channel);
    const actor = await this.actorGuid(userId);
    let answer: IFederationChannelActivityResponse;
    try {
      answer = await FederationClient.request(
        domain,
        "GET",
        `/channels/${encodeURIComponent(channel.guid)}/activity${options.catalog ? "?catalog=1" : ""}`,
        { actor, expect: "channelActivity" },
      );
    } catch (error) {
      if (options.catalog) throw error;
      const held = (await storage.activitySession.get(channel.id)) as HeldSession | null;
      return { session: held ? this.shown(held) : null, activities: null, instance: domain };
    }
    const { session } = await this.adopt(instance, channel, answer.session, answer.version);
    const at = new Date(0).toISOString();
    for (const activity of answer.activities ?? []) await activityService().allowFrameOrigin(activity.url);
    return {
      session,
      activities: answer.activities?.map((activity) => ({ ...activity, createdAt: at, updatedAt: at })) ?? null,
      instance: domain,
    };
  }

  /**
   * Start, join, leave or end the activity of a call elsewhere, for one of
   * ours: its owner does it, or refuses as it would its own, and its refusal
   * is thrown as it gave it.
   */
  static async act(
    channel: any,
    userId: number,
    action: "start" | "join" | "leave" | "end",
    activityId?: number,
  ): Promise<IActivitySession | null> {
    const { domain, instance } = await this.ownerOf(channel);
    const answer = await FederationClient.request(
      domain,
      "POST",
      `/channels/${encodeURIComponent(channel.guid)}/activity`,
      {
        actor: await this.actorGuid(userId),
        body: { action, ...(activityId === undefined ? {} : { activityId }) },
        expect: "channelActivity",
      },
    );
    const { session, changed } = await this.adopt(instance, channel, answer.session, answer.version);
    // the others here hear now, rather than when the owner's event arrives
    if (changed) await this.announce(channel, session);
    return session;
  }

  private static announce(channel: any, session: IActivitySession | null) {
    return SocketService.emitToChannel(channel.id, SocketEventType.ACTIVITY_SESSION_UPDATED, {
      channelId: channel.id,
      session,
    });
  }

  /** The owner of a call says what is open in it now. */
  static async applyUpdate(
    instance: any,
    payload: { channelGuid: string; session: IFederatedActivitySession | null; version: number },
  ): Promise<void> {
    const channel = await Channel.findOne({ where: { guid: payload.channelGuid, instanceId: instance.id } });
    if (!channel || !this.elsewhere(channel)) return;
    const { session, changed } = await this.adopt(instance, channel, payload.session, payload.version);
    if (changed) await this.announce(channel, session);
  }

  // ==================== What pages send ====================

  /** Hand a message to an instance's line for a session; settles once the request carrying it has been made. */
  private static enqueue(domain: string, channelGuid: string, sessionId: string, message: IFederatedActivityMessage) {
    const key = `${domain}|${channelGuid}|${sessionId}`;
    let line = lines.get(key);
    if (!line) lines.set(key, (line = { waiting: [], sending: false }));
    // an instance too slow to take them loses the oldest: the newest say where things stand
    while (line.waiting.length >= RELAY_BACKLOG) line.waiting.shift()!.sent();
    const sent = new Promise<void>((resolve) => line!.waiting.push({ message, sent: resolve }));
    if (!line.sending) {
      line.sending = true;
      void this.drain(key, line, { channelGuid, sessionId, domain });
    }
    return sent;
  }

  private static async drain(
    key: string,
    line: RelayLine,
    to: { channelGuid: string; sessionId: string; domain: string },
  ) {
    try {
      // what is sent in the same moment goes together
      await new Promise((resolve) => setTimeout(resolve, RELAY_GATHER_MS));
      while (line.waiting.length) {
        const batch = line.waiting.splice(0, RELAY_BATCH);
        const body: IFederationActivityRelayRequest = {
          channelGuid: to.channelGuid,
          sessionId: to.sessionId,
          messages: batch.map((entry) => entry.message),
        };
        try {
          await FederationClient.request(to.domain, "POST", "/activity/messages", { body });
        } catch (error: any) {
          appLogger.warn("[federation] activity messages were not taken", {
            domain: to.domain,
            count: batch.length,
            error: error?.message,
          });
        }
        batch.forEach((entry) => entry.sent());
      }
    } finally {
      line.sending = false;
      if (line.waiting.length) {
        line.sending = true;
        void this.drain(key, line, to);
      } else lines.delete(key);
    }
  }

  /** The channel a session is in, read once for however many messages it carries. */
  private static readonly channels = new Map<
    string,
    Promise<{ id: number; guid: string; instanceId: number | null }>
  >();
  private static channelOf(session: IActivitySession) {
    let found = this.channels.get(session.id);
    if (!found) {
      if (this.channels.size > 500) this.channels.clear();
      found = Channel.findByPk(session.channelId, { attributes: ["id", "guid", "instanceId"] }).then(
        (row: any) => row ?? Promise.reject(new Error("the session's channel is gone")),
      );
      this.channels.set(session.id, found!);
      found!.catch(() => this.channels.delete(session.id));
    }
    return found!;
  }

  /** Each participant's GUID, read once for however many messages a session carries. */
  private static readonly people = new Map<string, Promise<Map<number, string>>>();
  private static guidsOf(session: IActivitySession): Promise<Map<number, string>> {
    const key = `${session.id}:${session.participantIds.join(",")}`;
    let found = this.people.get(key);
    if (!found) {
      if (this.people.size > 500) this.people.clear();
      found = FederationShadows.userGuidsById(session.participantIds);
      this.people.set(key, found);
      found.catch(() => this.people.delete(key));
    }
    return found;
  }

  /**
   * In a call of ours: pass what one participant's page sent to the
   * participants from other instances, through their own. Those of ours were
   * given it over their sockets already. `skipDomain` is the instance it came
   * from, which gave it to its own people itself. Settles once every
   * instance's request has been made, so whoever relays for another instance
   * can keep its messages in order.
   */
  static async forward(
    session: IActivitySession,
    senderId: number,
    data: unknown,
    recipientIds: number[],
    skipDomain?: string,
  ): Promise<void> {
    if (!FederationPolicy.isEnabled() || !recipientIds.length) return;
    const guids = await this.guidsOf(session);
    const fromGuid = guids.get(senderId);
    if (!fromGuid) return;
    const local = FederationPolicy.localDomain();
    const byDomain = new Map<string, string[]>();
    for (const userId of recipientIds) {
      const guid = guids.get(userId);
      const domain = guid ? guidInstance(guid) : null;
      if (!guid || !domain || domain === local || domain === skipDomain) continue;
      byDomain.set(domain, [...(byDomain.get(domain) ?? []), guid]);
    }
    // everyone in it is ours, as in most calls: nothing more to do, or to read
    if (!byDomain.size) return;
    const channel = await this.channelOf(session);
    if (channel.instanceId) return;
    await Promise.all(
      [...byDomain].map(([domain, toGuids]) =>
        FederationPolicy.isAllowed(domain)
          ? this.enqueue(domain, channel.guid, session.id, { fromGuid, fromPageId: senderId, toGuids, data })
          : undefined,
      ),
    );
  }

  /**
   * In a call elsewhere: what one of our users' pages sent. Our own people in
   * it are given it here, straight away; the owner passes it to everyone else.
   * Returns why it was refused, or null once on its way.
   */
  static async send(session: IActivitySession, senderId: number, data: unknown, to?: number[]): Promise<string | null> {
    const channel = await this.channelOf(session).catch(() => null);
    if (!channel?.instanceId || !session.instance) return "That activity is not open for you.";
    if (!FederationPolicy.isAllowed(session.instance)) return "That activity's instance can't be reached from here.";
    const guids = await this.guidsOf(session);
    const fromGuid = guids.get(senderId);
    if (!fromGuid) return "That activity is not open for you.";
    const named = to ? new Set(to) : null;
    const recipients = session.participantIds.filter((userId) => userId !== senderId && (!named || named.has(userId)));
    const local = FederationPolicy.localDomain();
    const ours = recipients.filter((userId) => guidInstance(guids.get(userId) ?? "") === local);
    SocketService.emitToUsers(ours, SocketEventType.ACTIVITY_MESSAGE, {
      channelId: session.channelId,
      sessionId: session.id,
      fromUserId: senderId,
      fromPageId: session.pageIds?.[senderId],
      data,
    });
    const elsewhere = recipients.flatMap((userId) => {
      const guid = guids.get(userId);
      return guid && guidInstance(guid) !== local ? [guid] : [];
    });
    if (!named || elsewhere.length) {
      void this.enqueue(session.instance, channel.guid, session.id, {
        fromGuid,
        ...(named ? { toGuids: elsewhere } : {}),
        data,
      });
    }
    return null;
  }

  /**
   * Activity messages from another instance. For a call of ours, they are
   * what its own users' pages sent: each is checked as one of ours would be,
   * given to our people in the activity, and passed on to the other
   * instances'. For a call of the sender's, they are for our people in it.
   */
  static async receive(instance: any, body: IFederationActivityRelayRequest): Promise<void> {
    const channel = await Channel.findOne({ where: { guid: body.channelGuid } });
    if (!channel) return;
    const held = (await storage.activitySession.get(channel.id)) as HeldSession | null;
    if (!held || held.id !== body.sessionId) return;

    if (!channel.instanceId) {
      const senders = await FederationShadows.userIdsByGuid(body.messages.map((message) => message.fromGuid));
      const guids = await this.guidsOf(held);
      const idOf = new Map([...guids].map(([userId, guid]) => [guid, userId]));
      for (const message of body.messages) {
        const senderId = senders.get(message.fromGuid);
        // an instance speaks only for its own users, and only for those in the activity
        if (!senderId || guidInstance(message.fromGuid) !== instance.baseUrl) continue;
        if (!held.participantIds.includes(senderId) || !takeActivityToken(senderId)) continue;
        const named = message.toGuids ? new Set(message.toGuids.map((guid) => idOf.get(guid))) : null;
        const recipients = held.participantIds.filter((userId) => userId !== senderId && (!named || named.has(userId)));
        SocketService.emitToUsers(recipients, SocketEventType.ACTIVITY_MESSAGE, {
          channelId: channel.id,
          sessionId: held.id,
          fromUserId: senderId,
          data: message.data,
        });
        // in turn, so the other instances get them in the order this one sent them
        await this.forward(held, senderId, message.data, recipients, instance.baseUrl);
      }
      return;
    }

    if (channel.instanceId !== instance.id) return;
    const guids = await this.guidsOf(held);
    const idOf = new Map([...guids].map(([userId, guid]) => [guid, userId]));
    const local = FederationPolicy.localDomain();
    for (const message of body.messages) {
      const senderId = idOf.get(message.fromGuid) ?? 0;
      const named = message.toGuids ? new Set(message.toGuids.map((guid) => idOf.get(guid))) : null;
      const recipients = held.participantIds.filter(
        (userId) =>
          userId !== senderId && guidInstance(guids.get(userId) ?? "") === local && (!named || named.has(userId)),
      );
      const fromPageId = message.fromPageId ?? held.pageIds?.[senderId];
      // the page knows people by the owner's ids: one whose sender it can't name is no use to it
      if (fromPageId === undefined) continue;
      SocketService.emitToUsers(recipients, SocketEventType.ACTIVITY_MESSAGE, {
        channelId: channel.id,
        sessionId: held.id,
        fromUserId: senderId,
        fromPageId,
        data: message.data,
      });
    }
  }
}
