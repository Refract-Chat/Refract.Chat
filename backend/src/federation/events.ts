import { FederatedCallUserEvent, SocketEventType, guidInstance } from "@refract-chat/sdk";

import database from "../../models";
const { User, Server, Channel } = database;

import { appLogger } from "../middleware/logging";
import redisStorage from "../redis/redis";
import FederationAudience from "./audience";
import Outbox, { createActivity } from "./outbox";
import FederationPolicy from "./policy";
import { describeUser } from "./shadows";
import { describePresence } from "./presenceSource";
import FederationCall from "./call";

const USER_FIELDS = [
  "id",
  "guid",
  "username",
  "displayName",
  "avatarShape",
  "turbo",
  "isBot",
  "statusMessage",
  "icon",
  "banner",
  "instanceId",
  "updatedAt",
];

/**
 * How often the roster of a running call is sent again when nothing about it changed. A copy of
 * one lasts 15 minutes (CHANNEL_LIVE_TTL_SECONDS), so three may be lost before a copy runs out.
 */
const LIVE_REANNOUNCE_SECONDS = 4 * 60;

async function usersById(...ids: number[]): Promise<any[]> {
  const rows = await User.findAll({ where: { id: ids }, attributes: USER_FIELDS });
  return ids.map((id) => rows.find((row: any) => row.id === id) ?? null);
}

/**
 * What the rest of the backend calls when something changes that other
 * instances should hear about.
 *
 * Each does nothing unless federation is on and someone from elsewhere is
 * involved, and none ever throws: the change has already happened here, and
 * telling others is best effort, retried by the outbox.
 */
export default class FederationEvents {
  private static async safely(label: string, work: () => Promise<void>): Promise<void> {
    if (!FederationPolicy.isEnabled()) return;
    try {
      await work();
    } catch (error: any) {
      appLogger.error(`[federation] could not publish ${label}`, { error: error?.message });
    }
  }

  // ==================== Friends ====================

  /** A local user asked someone elsewhere to be friends. */
  static friendRequested(initiatorId: number, recipientId: number, friendshipGuid: string, friendshipId?: number) {
    return this.safely("friend.requested", async () => {
      const [from, to] = await usersById(initiatorId, recipientId);
      if (!from || from.instanceId || !to?.instanceId) return;
      const activity = createActivity(
        "friend.requested",
        { from: await describeUser(from), toGuid: to.guid, friendshipGuid },
        from.guid,
      );
      const subject = friendshipId ? { kind: "friendship" as const, id: friendshipId, userId: initiatorId } : undefined;
      await Outbox.publish(activity, [guidInstance(to.guid)!], subject);
    });
  }

  /** A local user accepted a request from someone elsewhere. */
  static friendAccepted(accepterId: number, requesterId: number, friendshipGuid: string) {
    return this.safely("friend.accepted", async () => {
      const [by, requester] = await usersById(accepterId, requesterId);
      if (!by || by.instanceId || !requester?.instanceId) return;
      const activity = createActivity(
        "friend.accepted",
        { by: await describeUser(by), requesterGuid: requester.guid, friendshipGuid },
        by.guid,
      );
      await Outbox.publish(activity, [guidInstance(requester.guid)!]);
    });
  }

  /**
   * A local user unfriended, declined, withdrew from or blocked someone
   * elsewhere. A friendship from before GUIDs were kept may have none.
   */
  static friendRemoved(byUserId: number, otherUserId: number, friendshipGuid: string | null) {
    return this.safely("friend.removed", async () => {
      const [by, other] = await usersById(byUserId, otherUserId);
      if (!by || by.instanceId || !other?.instanceId) return;
      const activity = createActivity(
        "friend.removed",
        { byGuid: by.guid, otherGuid: other.guid, friendshipGuid },
        by.guid,
      );
      await Outbox.publish(activity, [guidInstance(other.guid)!]);
    });
  }

  // ==================== Users ====================

  /** A local user's public profile changed: tell every instance holding a copy of them. */
  static userUpdated(userId: number) {
    return this.safely("user.updated", async () => {
      const [user] = await usersById(userId);
      if (!user || user.instanceId) return;
      const domains = await FederationAudience.knowingUser(userId);
      if (!domains.length) return;
      await Outbox.publish(
        createActivity("user.updated", { user: await describeUser(user, { includeProfile: true }) }, user.guid),
        domains,
      );
    });
  }

  /**
   * A local user's presence changed: only instances with accepted friends may
   * receive it. The source rechecks friendship even for cached audiences or
   * explicit `onlyDomains`, and includes only that instance's friend masks.
   */
  static presenceChanged(userId: number, onlyDomains?: string[]) {
    return this.safely("user.presence.updated", async () => {
      const domains = onlyDomains ?? (await FederationAudience.liveKnowingUser(userId));
      if (!domains.length) return;
      const snapshot = await describePresence(userId, domains);
      if (!snapshot) return;
      for (const [domain, presence] of snapshot.presences) {
        const activity = createActivity("user.presence.updated", presence, presence.userGuid);
        activity.createdAt = snapshot.updatedAt;
        await Outbox.publish(activity, [domain]);
      }
    });
  }

  /**
   * Two people's view of each other changed (they became friends, or one
   * blocked or unblocked the other): whichever of them is ours tells the
   * other's instance how they now appear.
   */
  static presenceBetween(userIdA: number, userIdB: number) {
    return this.safely("user.presence.updated", async () => {
      const [a, b] = await usersById(userIdA, userIdB);
      if (!a || !b) return;
      if (!a.instanceId && b.instanceId) await this.presenceChanged(a.id, [guidInstance(b.guid)!]);
      if (!b.instanceId && a.instanceId) await this.presenceChanged(b.id, [guidInstance(a.guid)!]);
    });
  }

  // ==================== Servers ====================

  /** The host sends its soundboard to every instance with members in this server. */
  static soundboardChanged(serverId: number) {
    return this.safely("server.soundboard.updated", async () => {
      const server = await Server.findByPk(serverId);
      if (!server || server.instanceId) return;
      // moved on even with nobody elsewhere to tell: an instance syncing it later must see it changed
      await redisStorage.federation.nextSoundboardVersion(server.guid);
      const domains = await FederationAudience.forServer(serverId);
      if (!domains.length) return;
      const FederationSoundboard = require("./soundboard").default as typeof import("./soundboard").default;
      await Outbox.publish(
        createActivity("server.soundboard.updated", await FederationSoundboard.describe(server)),
        domains,
      );
    });
  }

  /** Server events that change what its snapshot holds. */
  static readonly SERVER_SNAPSHOT_EVENTS = new Set<string>([
    SocketEventType.SERVER_UPDATED,
    SocketEventType.SERVER_MEMBER_JOINED,
    SocketEventType.SERVER_MEMBER_LEFT,
    SocketEventType.SERVER_MEMBER_UPDATED,
    SocketEventType.SERVER_MEMBER_TIMEOUT_UPDATED,
    SocketEventType.SERVER_ROLES_UPDATED,
    SocketEventType.SERVER_MEMBER_ROLES_UPDATED,
  ]);

  /**
   * Something in a server we own changed: its instances with members get a
   * fresh snapshot. Someone from elsewhere leaving is also told to their own
   * instance, which may have no one else left in it to receive a snapshot.
   */
  static serverChanged(serverId: number, event?: string, data?: any) {
    return this.safely("server.snapshot", async () => {
      const server = await Server.findByPk(serverId, { attributes: ["id", "guid", "instanceId"] });
      if (!server || server.instanceId) return;
      // before queuing, so no delivery of this change is built from a state cached before it
      await redisStorage.federation.bumpServerRevision(serverId);
      const domains = await FederationAudience.forServer(serverId);
      if (domains.length) await Outbox.publishSnapshot("server", serverId, domains);

      if (event === SocketEventType.SERVER_MEMBER_LEFT && data?.userId) {
        const [left] = await usersById(data.userId);
        if (left?.instanceId) {
          const activity = createActivity("server.removed", { serverGuid: server.guid, userGuids: [left.guid] });
          await Outbox.publish(activity, [guidInstance(left.guid)!]);
        }
      }
    });
  }

  /**
   * An event in the calendar of a server we own was made, changed or deleted.
   * Events are kept here alone: the instances with members in it are only
   * told, so their people's apps ask again.
   */
  static calendarChanged(serverId: number, data: any) {
    return this.safely("server.calendar.updated", async () => {
      const server = await Server.findByPk(serverId, { attributes: ["guid", "instanceId"] });
      const eventId = Number(data?.eventId);
      if (!server || server.instanceId || !Number.isSafeInteger(eventId) || eventId <= 0) return;
      if (!["created", "updated", "deleted"].includes(data?.change)) return;
      const domains = await FederationAudience.forServer(serverId);
      if (!domains.length) return;
      await Outbox.publish(
        createActivity("server.calendar.updated", { serverGuid: server.guid, eventId, change: data.change }),
        domains,
      );
    });
  }

  /**
   * A server we own is about to be deleted: note who to tell while its members
   * can still be found, and return what tells them.
   */
  static async serverDeleting(serverId: number): Promise<() => Promise<void>> {
    if (!FederationPolicy.isEnabled()) return async () => undefined;
    const server = await Server.findByPk(serverId, { attributes: ["guid", "instanceId"] });
    if (!server || server.instanceId) return async () => undefined;
    const domains = await FederationAudience.forServer(serverId);
    return () =>
      this.safely("server.removed", async () => {
        if (!domains.length) return;
        await Outbox.publish(createActivity("server.removed", { serverGuid: server.guid, userGuids: null }), domains);
      });
  }

  // ==================== Messages ====================

  /**
   * A message in a channel we own was written or edited: tell the instances
   * of everyone who can see it. Called for every channel event; ignores the
   * rest, and channels that are copies of someone else's.
   */
  static channelEvent(channel: any, event: string, data: any) {
    if (event === SocketEventType.CHANNEL_PRIVATE_CREATED || event === SocketEventType.CHANNEL_MEMBER_LEFT) {
      return this.conversationChanged(channel, event, data);
    }
    if (this.LIVE_EVENTS.has(event)) return this.callChanged(channel, event === SocketEventType.CHANNEL_ROOM_FINISHED);
    if (event === SocketEventType.CHANNEL_TYPING) return this.typingChanged(channel, data);
    if (event === SocketEventType.CHANNEL_CALL_CANCELLED) return this.callCancelled(channel, data);
    if (event === SocketEventType.ACTIVITY_SESSION_UPDATED) return this.activityChanged(channel, data);
    if (
      event !== SocketEventType.CHANNEL_MESSAGE_ADDED &&
      event !== SocketEventType.CHANNEL_MESSAGE_UPDATED &&
      event !== SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED &&
      event !== SocketEventType.CHANNEL_MESSAGE_REACTION_REMOVED &&
      event !== SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED
    ) {
      return Promise.resolve();
    }
    return this.safely("message", async () => {
      if (channel.instanceId) return;
      const messageId = event === SocketEventType.CHANNEL_MESSAGE_ADDED ? data?.message?.id : data?.messageId;
      if (!messageId) return;
      // the writer's own instance too: should our answer to it have been lost, this is how it hears
      const domains = await FederationAudience.forChannelViewers(channel);
      if (!domains.length) return;
      const FederationMessages = require("./messages").default as typeof import("./messages").default;
      const described = await FederationMessages.describe(messageId);
      if (!described) return;
      const activity =
        event === SocketEventType.CHANNEL_MESSAGE_ADDED
          ? createActivity("message.created", described)
          : createActivity("message.updated", { message: described.message });
      // whoever wrote a new message hears whether each instance took it
      const authorId = event === SocketEventType.CHANNEL_MESSAGE_ADDED ? Number(data?.message?.createdBy) : 0;
      const subject = authorId
        ? { kind: "message" as const, id: messageId, channelId: channel.id, userId: authorId }
        : undefined;
      await Outbox.publish(activity, domains, subject);
    });
  }

  /**
   * Someone joined or left a conversation we own: the instances of everyone
   * in it get its new member list, and someone from elsewhere who left is
   * told to their own instance, which may have no one else left in it.
   */
  private static conversationChanged(channel: any, event: string, data: any) {
    return this.safely("channel.snapshot", async () => {
      if (channel.instanceId || channel.serverId) return;
      const domains = new Set(await FederationAudience.forPrivateChannel(channel.id));
      const route = await FederationCall.get(channel);
      // The media host still needs membership updates after its final local
      // member leaves, until the remaining callers finish that same call.
      if (route && !FederationPolicy.isLocal(route.hostDomain)) domains.add(route.hostDomain);
      if (domains.size) await Outbox.publishSnapshot("channel", channel.id, domains);
      if (event === SocketEventType.CHANNEL_MEMBER_LEFT && data?.userId) {
        const [left] = await usersById(data.userId);
        if (left?.instanceId) {
          const activity = createActivity("channel.removed", { channelGuid: channel.guid, userGuids: [left.guid] });
          await Outbox.publish(activity, [guidInstance(left.guid)!]);
        }
      }
    });
  }

  // ==================== Calls ====================

  /** Channel events after which who is in a call, or what they share, may differ. */
  static readonly LIVE_EVENTS = new Set<string>([
    SocketEventType.CHANNEL_PARTICIPANT_JOINED,
    SocketEventType.CHANNEL_PARTICIPANT_LEFT,
    SocketEventType.CHANNEL_LIVE_UPDATED,
    SocketEventType.CHANNEL_ROOM_FINISHED,
    SocketEventType.CHANNEL_USER_AUDIO_START,
    SocketEventType.CHANNEL_USER_AUDIO_STOP,
    SocketEventType.CHANNEL_USER_WEBCAM_START,
    SocketEventType.CHANNEL_USER_WEBCAM_STOP,
    SocketEventType.CHANNEL_USER_SCREEN_START,
    SocketEventType.CHANNEL_USER_SCREEN_STOP,
  ]);

  /** Who is in a call in a channel we own changed: the instances of everyone who can see it are told. */
  private static callChanged(channel: any, finished = false) {
    return this.safely("channel.live.updated", async () => {
      await FederationCall.publishLive(channel, finished);
      if (channel.instanceId) return;
      const domains = await FederationAudience.liveForChannelViewers(channel);
      if (!domains.length) return;
      const storage = require("../redis/redis").default as typeof import("../redis/redis").default;
      const live = await storage.channelLive.getChannelLive(channel.id);
      const activity = createActivity("channel.live.updated", {
        channelGuid: channel.guid,
        live: {
          version: live?.lastUpdated ?? Date.now(),
          users: (live?.users ?? []).map((user: any) => ({
            userGuid: user.guid,
            username: user.username,
            isMuted: !!user.isMuted,
            isDeaf: !!user.isDeaf,
            isAfk: !!user.isAfk,
            streams: user.streams ?? [],
          })),
        },
      });
      await Outbox.publish(activity, domains);
      // sent now, so not again until a while after: see callStillRunning
      const again = `live-reannounce:${channel.guid}`;
      await redisStorage.federation.releaseThrottle(again);
      if (!finished) await redisStorage.federation.throttle(again, LIVE_REANNOUNCE_SECONDS);
    });
  }

  /**
   * A call in a channel we own is still running and nothing about it changed: who is in it is
   * sent again every few minutes, to the instances told of its changes.
   *
   * Rosters go on the live lane, which gives up on a delivery after two quick retries, and a copy
   * of one lasts 15 minutes. The apps report their own mute and deafen state every half minute,
   * which sends the roster again as a side effect, but nothing here may depend on that: a call
   * of bots, or of people on an app that does not, would empty on every other instance a quarter
   * of an hour in while it went on here, and an update lost on the way would stay lost. Asked by
   * the reconcile loop each time it finds a room as it was; every send, this one or a change's,
   * starts the wait again, and it is claimed in Redis, so it is sent once however many ask.
   */
  static callStillRunning(channel: { id: number; guid: string; instanceId?: number | null }) {
    return this.safely("channel.live.updated", async () => {
      if (channel.instanceId) return;
      if (!(await redisStorage.federation.throttle(`live-reannounce:${channel.guid}`, LIVE_REANNOUNCE_SECONDS))) return;
      // the whole row: who may see the channel decides which instances hear of it
      const row = await Channel.findByPk(channel.id);
      if (row && !row.instanceId) await this.callChanged(row);
    });
  }

  /** What is open in a call of ours changed: the instances of everyone who can see the channel are told. */
  private static activityChanged(channel: any, data: any) {
    return this.safely("channel.activity.updated", async () => {
      const FederationActivities = require("./activities").default as typeof import("./activities").default;
      await FederationActivities.sessionChanged(channel, data?.session ?? null);
    });
  }

  /** Someone started a call in a conversation we own: the instances of the others in it ring too. */
  static callRinging(channel: any, callerId: number) {
    return this.safely("channel.call.ringing", async () => {
      if (channel.instanceId || channel.serverId) return;
      const domains = await FederationAudience.forPrivateChannel(channel.id);
      if (!domains.length) return;
      const [caller] = await usersById(callerId);
      if (!caller) return;
      await Outbox.publish(
        createActivity("channel.call.ringing", { channelGuid: channel.guid, caller: await describeUser(caller) }),
        domains,
      );
    });
  }

  /** A call in a conversation we own was given up before anyone answered: the others' instances stop ringing. */
  private static callCancelled(channel: any, data: any) {
    return this.safely("channel.call.cancelled", async () => {
      if (channel.instanceId || channel.serverId) return;
      const domains = await FederationAudience.liveForChannelViewers(channel);
      if (!domains.length) return;
      const [caller] = data?.callerId ? await usersById(data.callerId) : [null];
      await Outbox.publish(
        createActivity("channel.call.cancelled", { channelGuid: channel.guid, callerGuid: caller?.guid ?? null }),
        domains,
      );
    });
  }

  /** Events for one person about a call, that a user from elsewhere hears of through their own instance. */
  static readonly CALL_USER_EVENTS: Record<string, FederatedCallUserEvent> = {
    [SocketEventType.VOICE_DISCONNECTED]: "disconnected",
    [SocketEventType.VOICE_ACCESS_REVOKED]: "access_revoked",
    [SocketEventType.VOICE_MOVE_REQUESTED]: "move_requested",
  };

  /**
   * One of those events, for someone from elsewhere: they have no sockets
   * here, so their home instance tells their client.
   */
  static callUser(user: { id: number; guid: string; instanceId: number | null }, event: string, data: any) {
    return this.safely("channel.call.user", async () => {
      const kind = this.CALL_USER_EVENTS[event];
      if (!kind || !user.instanceId) return;
      // a move names the call they are in as its source, and where they go as its channel
      const channelId = Number(kind === "move_requested" ? data?.sourceChannelId : data?.channelId);
      const channel = channelId ? await Channel.findByPk(channelId, { attributes: ["guid", "instanceId"] }) : null;
      if (!channel || channel.instanceId) return;
      let toChannelGuid: string | undefined;
      if (kind === "move_requested") {
        const target = data?.channelId
          ? await Channel.findByPk(data.channelId, { attributes: ["guid", "instanceId"] })
          : null;
        if (!target || target.instanceId) return;
        toChannelGuid = target.guid;
      }
      await Outbox.publish(
        createActivity("channel.call.user", {
          channelGuid: channel.guid,
          userGuid: user.guid,
          kind,
          ...(toChannelGuid ? { toChannelGuid, temporary: !!data?.temporary } : {}),
        }),
        [guidInstance(user.guid)!],
      );
    });
  }

  // ==================== Typing ====================

  /** One of ours started or stopped typing in a channel elsewhere: its owner keeps the list. */
  static typingSet(user: any, channel: any, typing: boolean) {
    return this.safely("channel.typing.set", async () => {
      if (user.instanceId || !channel.instanceId) return;
      await Outbox.publish(createActivity("channel.typing.set", { channelGuid: channel.guid, typing }, user.guid), [
        guidInstance(channel.guid)!,
      ]);
    });
  }

  /** Who is typing in a channel we own changed: the instances of everyone who can see it get the list. */
  private static typingChanged(channel: any, data: any) {
    return this.safely("channel.typing.updated", async () => {
      if (channel.instanceId) return;
      const domains = await FederationAudience.liveForChannelViewers(channel);
      if (!domains.length) return;
      const users = (Array.isArray(data?.typing) ? data.typing : [])
        .filter((user: any) => user?.userGuid)
        .map((user: any) => ({ userGuid: user.userGuid, username: String(user.username ?? "") }));
      await Outbox.publish(createActivity("channel.typing.updated", { channelGuid: channel.guid, users }), domains);
    });
  }

  // ==================== Buzz ====================

  /**
   * One of ours buzzed a conversation, and the ones of ours in it have been
   * shaken. A conversation held elsewhere is told to its owner, which passes
   * it on; in one we own, the instances of the others in it are told here.
   */
  static buzzSent(senderGuid: string, channel: any) {
    return this.safely("channel.buzz", async () => {
      if (channel.serverId) return;
      if (channel.instanceId) {
        await Outbox.publish(createActivity("channel.buzz.sent", { channelGuid: channel.guid }, senderGuid), [
          guidInstance(channel.guid)!,
        ]);
        return;
      }
      await this.publishBuzz(channel, senderGuid);
    });
  }

  /**
   * Someone from `fromDomain` buzzed a conversation we own: the instances of
   * the others in it are told, but not theirs, which shook its own already.
   */
  static buzzRelayed(channel: any, senderGuid: string, fromDomain: string) {
    return this.safely("channel.buzz", () => this.publishBuzz(channel, senderGuid, fromDomain));
  }

  private static async publishBuzz(channel: any, senderGuid: string, skipDomain?: string) {
    if (channel.instanceId || channel.serverId) return;
    const domains = (await FederationAudience.forPrivateChannel(channel.id)).filter((domain) => domain !== skipDomain);
    if (!domains.length) return;
    await Outbox.publish(createActivity("channel.buzz", { channelGuid: channel.guid, senderGuid }), domains);
  }

  /** A message in a channel we own was deleted. */
  static messageDeleted(channelId: number, messageGuid: string) {
    return this.safely("message.deleted", async () => {
      const channel = await Channel.findByPk(channelId);
      if (!channel || channel.instanceId) return;
      const domains = await FederationAudience.forChannelViewers(channel);
      if (!domains.length) return;
      await Outbox.publish(createActivity("message.deleted", { messageGuid, channelGuid: channel.guid }), domains);
    });
  }
}
