import {
  API_ERROR_MESSAGES,
  ClientKind,
  GUID,
  IClientKind,
  IClientPreferences,
  IChannelLiveUser,
  IFederatedChannelLive,
  IFederatedUser,
  IFederationActivityPayloads,
  IFederationVoiceTokenResponse,
  SocketEventType,
  entranceSoundFor,
  guidInstance,
} from "@refract-chat/sdk";

import database from "../../models";
const { Channel, Server, User } = database;

import { ApplicationError } from "../lib/applicationError";
import { appLogger } from "../middleware/logging";
import storage from "../redis/redis";
import SocketService from "../services/socket";
import PushService from "../services/push";
import ChannelService from "../services/channel";
import FederationClient from "./client";
import { InboxRejection } from "./inbox";
import FederationPolicy from "./policy";
import InstanceRegistry from "./registry";
import FederationShadows from "./shadows";
import FederationCall from "./call";

/** The events a client hears as someone starts or stops sharing each kind of stream. */
const STREAM_EVENTS: Record<string, { start: string; stop: string }> = {
  audio: { start: SocketEventType.CHANNEL_USER_AUDIO_START, stop: SocketEventType.CHANNEL_USER_AUDIO_STOP },
  webcam: { start: SocketEventType.CHANNEL_USER_WEBCAM_START, stop: SocketEventType.CHANNEL_USER_WEBCAM_STOP },
  screen: { start: SocketEventType.CHANNEL_USER_SCREEN_START, stop: SocketEventType.CHANNEL_USER_SCREEN_STOP },
};

const pendingServerLive = new Map<string, Promise<void>>();
/**
 * How often viewing a copied server may ask its owner for rosters. The owner
 * pushes every change, so this only recovers missed ones; shorter than a
 * roster's life here, so one that expired is asked for again on the next view.
 */
const SERVER_LIVE_REFRESH_SECONDS = 10 * 60;
/** How soon a viewer may ask again when the owner gave no usable answer. */
const SERVER_LIVE_RETRY_SECONDS = 60;
/** At most this many people in one pushed roster are asked for when we hold no copy of them. */
const MAX_ROSTER_LOOKUPS = 5;
/** Someone a roster named whom their instance wouldn't describe isn't asked for again for this long. */
const ROSTER_LOOKUP_SECONDS = 5 * 60;

/**
 * Calls in channels shared with other instances.
 *
 * A call happens on the LiveKit of the instance that owns the channel. Our
 * users get their token from it through us, and connect there directly; we
 * keep a copy of who is in the call, so sidebars here show it too.
 */
export default class FederationVoice {
  /**
   * Viewing a copied server also recovers calls whose earlier updates we
   * missed: at most every SERVER_LIVE_REFRESH_SECONDS for each viewer, or at
   * once when `force`d (a periodic refresh of the server). Asked as the viewer,
   * so the owner answers for the channels they may see and no others.
   */
  static refreshServerLive(serverId: number, userId: number, options: { force?: boolean } = {}): Promise<void> {
    if (!FederationPolicy.isEnabled()) return Promise.resolve();
    const key = `${serverId}:${userId}`;
    const pending = pendingServerLive.get(key);
    if (pending) return pending;
    const request = this.refreshServerLiveNow(serverId, userId, !!options.force)
      .catch((error) => {
        // An unavailable or older peer must not hide the other servers' live data.
        appLogger.warn("[federation] could not refresh server voice presence", { serverId, error: error?.message });
      })
      .finally(() => {
        if (pendingServerLive.get(key) === request) pendingServerLive.delete(key);
      });
    pendingServerLive.set(key, request);
    return request;
  }

  private static async refreshServerLiveNow(serverId: number, userId: number, force: boolean): Promise<void> {
    const server = await Server.findByPk(serverId);
    if (!server?.instanceId) return;
    const domain = guidInstance(server.guid)!;
    FederationPolicy.assertAllowed(domain);
    const claim = `server-live:${serverId}:${userId}`;
    const claimed = await storage.federation.throttle(claim, SERVER_LIVE_REFRESH_SECONDS);
    if (!claimed && !force) return;
    const user = await User.findByPk(userId, { attributes: ["guid"] });
    if (!user) return;
    let answer;
    try {
      answer = await FederationClient.request(domain, "GET", `/servers/${encodeURIComponent(server.guid)}/live`, {
        actor: user.guid,
        expect: "serverLive",
      });
    } catch (error) {
      // An owner that didn't answer is asked again in a minute, not a whole window later: the copy
      // of a roster outlives the window by only five minutes, and a viewer whose one request failed
      // was otherwise left looking at an empty channel for the rest of it.
      await storage.federation.releaseThrottle(claim);
      await storage.federation.throttle(claim, SERVER_LIVE_RETRY_SECONDS);
      throw error;
    }
    const { channels, users } = answer;
    const instance = await InstanceRegistry.getByDomain(domain);
    if (!instance || instance.id !== server.instanceId) return;
    await FederationShadows.upsertUsers(instance, users);
    const copies = await Channel.findAll({
      where: { serverId, instanceId: server.instanceId, type: "SERVER_VOICE" },
    });
    const byGuid = new Map<string, any>(copies.map((channel: any) => [channel.guid, channel]));
    for (const entry of channels) {
      const channel = byGuid.get(entry.channelGuid);
      if (channel) await this.applyLiveToChannel(channel, entry.live, true);
    }
  }

  /** The call's owner verifies the participant and publishes its own voice indicators. */
  static async requestVoiceState(
    userId: number,
    channel: any,
    state: { isMuted: boolean; isDeaf: boolean; participantSid?: string },
  ): Promise<{ isMuted: boolean; isDeaf: boolean }> {
    const domain = await FederationCall.host(channel);
    FederationPolicy.assertAllowed(domain);
    const user = await User.findByPk(userId, { attributes: ["guid"] });
    return FederationClient.request(domain, "POST", "/voice/state", {
      actor: user.guid,
      body: { channelGuid: channel.guid, ...state },
      expect: "voiceState",
    });
  }

  /** The call's owning instance validates and broadcasts our user's own AFK state. */
  static async requestAfk(userId: number, channel: any, isAfk: boolean): Promise<{ isAfk: boolean }> {
    const domain = await FederationCall.host(channel);
    FederationPolicy.assertAllowed(domain);
    const user = await User.findByPk(userId, { attributes: ["guid"] });
    return FederationClient.request(domain, "POST", "/voice/afk", {
      actor: user.guid,
      body: { channelGuid: channel.guid, isAfk },
      expect: "voiceAfk",
    });
  }

  /** A token for one of our users to join a call in another instance's channel, on that instance's LiveKit. */
  static async requestToken(
    userId: number,
    channel: any,
    client: IClientKind = ClientKind.DESKTOP,
  ): Promise<IFederationVoiceTokenResponse> {
    const domain = guidInstance(channel.guid)!;
    FederationPolicy.assertAllowed(domain);
    const user = await User.findByPk(userId, { attributes: ["id", "guid", "username", "preferences"] });
    let preferences: Partial<IClientPreferences> = {};
    try {
      preferences = typeof user.preferences === "string" ? JSON.parse(user.preferences) : user.preferences;
    } catch {
      // A malformed preference must never prevent joining a call.
    }
    // Preferences use our server-copy ID; the chosen sound ID belongs to the
    // host's soundboard. The host checks that it still exists in this server.
    const entranceSoundId = channel.serverId ? entranceSoundFor(preferences?.entranceSounds, channel.serverId) : null;
    const answer = await FederationClient.request(domain, "POST", "/voice/token", {
      actor: user.guid,
      body: { channelGuid: channel.guid, client, ...(entranceSoundId !== null ? { entranceSoundId } : {}) },
      expect: "voiceToken",
    });
    // the client connects wherever this says: only ever the LiveKit its well-known file names
    if (!(await InstanceRegistry.voiceServerFor(domain, answer.serverUrl))) {
      throw new ApplicationError(
        "federation_instance_unreachable",
        API_ERROR_MESSAGES.federation_instance_unreachable,
        502,
      );
    }
    if (answer.roomName !== channel.guid) {
      throw new ApplicationError(
        "federation_instance_unreachable",
        "The instance returned a voice room that does not match the requested channel. Please try again.",
        502,
      );
    }
    // starting a call in a conversation rings the others of ours in it from here, unless they can't be messaged
    if (!channel.serverId && !(await ChannelService.messagingRefusal(channel.id, user.id))) {
      await this.ring(channel, user);
    }
    return {
      participantToken: answer.participantToken,
      serverUrl: answer.serverUrl,
      roomName: answer.roomName,
      ...(answer.encryptionKey !== undefined ? { encryptionKey: answer.encryptionKey } : {}),
    };
  }

  /** Our copy of a channel the sending instance owns. */
  private static async copyOf(instance: any, channelGuid: GUID) {
    return Channel.findOne({ where: { guid: channelGuid, instanceId: instance.id } });
  }

  /** Who is in a call elsewhere, kept as the live record of our copy of its channel. */
  static async applyLive(instance: any, channelGuid: GUID, live: IFederatedChannelLive) {
    const channel = await this.copyOf(instance, channelGuid);
    if (!channel) return;
    // Our LiveKit is authoritative when this copy hosts a private call.
    const route = await FederationCall.get(channel);
    if (route && FederationPolicy.isLocal(route.hostDomain)) return;
    await this.learnParticipants(live);
    await this.applyLiveToChannel(channel, live);
  }

  /**
   * A pushed roster names people by GUID, and only those we hold a copy of can be listed. Someone
   * who joined the server a moment ago can be in its call before the member list naming them gets
   * here (rosters and snapshots travel on different queues), and was then left out until the roster
   * next changed. So the few we don't know are asked for from their own instances first.
   */
  private static async learnParticipants(live: IFederatedChannelLive) {
    const guids = [...new Set(live.users.map((user) => user.userGuid))];
    const known = await FederationShadows.userIdsByGuid(guids);
    const unknown = guids.filter((guid) => !known.has(guid) && !FederationPolicy.isLocal(guidInstance(guid)));
    await Promise.all(
      unknown.slice(0, MAX_ROSTER_LOOKUPS).map(async (guid) => {
        try {
          if (!(await storage.federation.throttle(`roster-user:${guid}`, ROSTER_LOOKUP_SECONDS))) return;
          await FederationShadows.lookupRemoteUser(guidInstance(guid)!, guid);
        } catch (error: any) {
          // listed once their instance answers; the roster is sent again every few minutes
          appLogger.debug("[federation] could not look up someone in a call", { guid, error: error?.message });
        }
      }),
    );
  }

  static async applyLiveToChannel(channel: any, live: IFederatedChannelLive, refresh = false) {
    const ids = await FederationShadows.userIdsByGuid(live.users.map((user) => user.userGuid));
    // a bot in the call is marked as one here too, as the owner's own roster marks it
    const bots = new Set<number>(
      ids.size
        ? (await User.findAll({ where: { id: [...ids.values()], isBot: true }, attributes: ["id"] })).map(
            (row: any) => row.id,
          )
        : [],
    );
    const liveUsers: IChannelLiveUser[] = live.users.flatMap((user) => {
      const id = ids.get(user.userGuid);
      return id
        ? [
            {
              id,
              guid: user.userGuid,
              username: String(user.username ?? ""),
              ...(bots.has(id) ? { isBot: true } : {}),
              isMuted: !!user.isMuted,
              isDeaf: !!user.isDeaf,
              isAfk: !!user.isAfk,
              streams: Array.isArray(user.streams) ? user.streams : [],
            },
          ]
        : [];
    });
    const previous = await storage.channelLive.getChannelLive(channel.id);
    const { live: record, changed } = await storage.channelLive.syncUsers(
      channel.id,
      channel.guid,
      channel.serverId,
      liveUsers,
      undefined,
      false,
      live.version,
      refresh,
    );
    if (!changed) return;
    await this.announceLiveChanges(channel, previous?.users ?? [], record);
    await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_LIVE_UPDATED, {
      channelId: channel.id,
      channelGuid: channel.guid,
      channelLive: record,
    });
  }

  /**
   * Tell our users what a new list of who is in a call changed, with the same
   * events the owner's own clients had from its LiveKit: who joined or left,
   * who started or stopped sharing, and the call ending.
   */
  private static async announceLiveChanges(channel: any, before: IChannelLiveUser[], live: any) {
    const after: IChannelLiveUser[] = live?.users ?? [];
    const base = { channelId: channel.id, channelGuid: channel.guid, channelLive: live };
    const was = new Map(before.map((user) => [user.id, user]));
    const now = new Map(after.map((user) => [user.id, user]));

    for (const user of after) {
      if (!was.has(user.id)) {
        await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_PARTICIPANT_JOINED, { ...base, user });
      }
    }
    for (const user of before) {
      if (!now.has(user.id)) {
        await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_PARTICIPANT_LEFT, {
          ...base,
          userId: user.id,
          userGuid: user.guid,
        });
      }
    }
    for (const user of after) {
      const had = new Set((was.get(user.id)?.streams ?? []).map((stream) => stream.streamType));
      const has = new Set((user.streams ?? []).map((stream) => stream.streamType));
      for (const streamType of has) {
        if (had.has(streamType) || !STREAM_EVENTS[streamType]) continue;
        await SocketService.emitToChannel(channel.id, STREAM_EVENTS[streamType].start, {
          ...base,
          userId: user.id,
          userGuid: user.guid,
          streamType,
        });
      }
      for (const streamType of had) {
        if (has.has(streamType) || !STREAM_EVENTS[streamType]) continue;
        await SocketService.emitToChannel(channel.id, STREAM_EVENTS[streamType].stop, {
          ...base,
          userId: user.id,
          userGuid: user.guid,
          streamType,
        });
      }
    }
    if (before.length && !after.length) {
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_ROOM_FINISHED, {
        channelId: channel.id,
        channelGuid: channel.guid,
      });
    }
  }

  /** Nobody answered a call in a conversation another instance owns, and its caller gave up: stop ringing ours. */
  static async applyCancelled(instance: any, channelGuid: GUID, callerGuid: GUID | null) {
    const channel = await this.copyOf(instance, channelGuid);
    if (!channel || channel.serverId) return;
    const callerId = callerGuid
      ? ((await FederationShadows.userIdsByGuid([callerGuid])).get(callerGuid) ?? null)
      : null;
    await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_CALL_CANCELLED, {
      channelId: channel.id,
      channelGuid: channel.guid,
      callerId,
    });
  }

  /**
   * The owner of a call did something to one of our users in it: tell their
   * client, in our ids, as the owner would have told one of its own.
   */
  static async applyCallUser(instance: any, payload: IFederationActivityPayloads["channel.call.user"]) {
    const [channel, user] = await Promise.all([
      this.copyOf(instance, payload.channelGuid),
      User.findOne({ where: { guid: payload.userGuid, instanceId: null }, attributes: ["id"] }),
    ]);
    if (!channel || !user) return;

    if (payload.kind === "move_requested") {
      // a channel we hold no copy of is one they can't see from here
      const target = payload.toChannelGuid ? await this.copyOf(instance, payload.toChannelGuid) : null;
      if (!target || target.serverId !== channel.serverId) return;
      await SocketService.emitToUser(user.id, SocketEventType.VOICE_MOVE_REQUESTED, {
        sourceChannelId: channel.id,
        channelId: target.id,
        serverId: channel.serverId,
        channel: await ChannelService.getById(target.id),
        temporary: !!payload.temporary,
        hidden: false,
      });
      return;
    }

    const event =
      payload.kind === "disconnected" ? SocketEventType.VOICE_DISCONNECTED : SocketEventType.VOICE_ACCESS_REVOKED;
    await SocketService.emitToUser(user.id, event, { channelId: channel.id });
  }

  /**
   * Someone started a call in a conversation another instance owns: ring our
   * people in it. Calls by our own users were rung here as they started them,
   * so a report of one is never taken from another instance.
   */
  static async applyRinging(instance: any, channelGuid: GUID, caller: IFederatedUser) {
    const channel = await this.copyOf(instance, channelGuid);
    if (!channel || FederationPolicy.isLocal(guidInstance(caller.guid))) return;
    const callerId = (await FederationShadows.userIdsByGuid([caller.guid])).get(caller.guid);
    if (!callerId) return;
    await this.ring(channel, await User.findByPk(callerId, { attributes: ["id", "guid", "username"] }));
  }

  /** Ring everyone of ours in a copied conversation but the caller. */
  private static async ring(channel: any, caller: any) {
    await SocketService.emitToChannelExcept(channel.id, caller.id, SocketEventType.CHANNEL_CALL_RINGING, {
      channelId: channel.id,
      channelGuid: channel.guid,
      caller: { id: caller.id, guid: caller.guid, username: caller.username },
      startedAt: Date.now(),
    });
    PushService.queueCall(channel.id, caller.id);
  }
}
