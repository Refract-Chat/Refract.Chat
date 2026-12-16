import crypto from "node:crypto";
import {
  API_ERROR_MESSAGES,
  SocketEventType,
  guidInstance,
  type IClientKind,
  type IFederatedChannelLive,
} from "@refract-chat/sdk";
import database from "../../models";
import { ApplicationError } from "../lib/applicationError";
import storage from "../redis/redis";
import { withLock } from "../redis/locks";
import ChannelMemberService from "../services/channelMember";
import VoiceAfkService from "../services/voiceAfk";
import SocketService from "../services/socket";
import FederationAudience from "./audience";
import FederationClient from "./client";
import FederationPolicy from "./policy";
import InstanceRegistry from "./registry";

export interface PrivateCallRoute {
  callId: string;
  generation: number;
  hostDomain: string;
  /** held only by the conversation's owner and the call's host; see `remember` */
  encryptionKey: string;
  initiatorGuid?: string;
}

const routeKey = (channelGuid: string) => `federation:call:${channelGuid}`;
// The route's compare-and-set steps below are single scripts rather than reads and writes under
// `call:{guid}`: the route is renewed from live-state publishing, which runs inside socket events
// emitted while that lock is already held (a room finishing), and the lock is not reentrant.
const unavailable = () => new ApplicationError("federation_instance_unreachable", "The call host is unavailable.", 502);

/** The conversation owner arbitrates one host and key; the initiating instance hosts its media. */
export default class FederationCall {
  static async applies(channel: any): Promise<boolean> {
    return (
      !channel.serverId &&
      FederationPolicy.isEnabled() &&
      (!!channel.instanceId ||
        !!(await this.get(channel)) ||
        (await FederationAudience.forPrivateChannel(channel.id)).length > 0)
    );
  }

  static get(channel: any): Promise<PrivateCallRoute | null> {
    return storage.getRedis(routeKey(channel.guid));
  }

  /** Bind the current reservation to the actual LiveKit room, never just its reusable channel name. */
  static async rememberRoom(channel: any, roomSid: string) {
    const route = await this.get(channel);
    if (!route || !roomSid || !FederationPolicy.isLocal(route.hostDomain)) return;
    await storage.client.eval(
      `local current = redis.call("GET", KEYS[1])
       if not current or cjson.decode(current).callId ~= ARGV[1] then return 0 end
       local bound = redis.call("GET", KEYS[3])
       if bound and bound ~= ARGV[1] then return 0 end
       redis.call("SET", KEYS[3], ARGV[1], "EX", 604800)
       redis.call("SET", KEYS[2], ARGV[2], "EX", 900)
       return 1`,
      {
        keys: [
          routeKey(channel.guid),
          `federation:call-room:${channel.guid}:${route.callId}`,
          `federation:room-call:${roomSid}`,
        ],
        arguments: [route.callId, roomSid],
      },
    );
  }

  static async matchesRoom(channel: any, roomSid: unknown): Promise<boolean> {
    const route = await this.get(channel);
    if (!route) return true;
    return (
      FederationPolicy.isLocal(route.hostDomain) &&
      typeof roomSid === "string" &&
      (await storage.client.get(`federation:call-room:${channel.guid}:${route.callId}`)) === roomSid
    );
  }

  static async remember(channel: any, route: PrivateCallRoute, seconds = 120) {
    // The media key is for the clients in the call. Only the owner (which hands it
    // out) and the host (which gives it to those joining there) keep it; any other
    // instance in the conversation keeps where the call is, not how to decrypt it
    const keeps = !channel.instanceId || FederationPolicy.isLocal(route.hostDomain);
    const stored = keeps ? route : { ...route, encryptionKey: undefined };
    const accepted = await storage.client.eval(
      `if redis.call("GET", KEYS[2]) == ARGV[2] then return 0 end
       if tonumber(redis.call("GET", KEYS[3]) or 0) > tonumber(ARGV[3]) then return 0 end
       local current = redis.call("GET", KEYS[1])
       if current then
         local known = cjson.decode(current)
         if tonumber(known.generation or 0) > tonumber(ARGV[3]) then return 0 end
         if tonumber(known.generation or 0) == tonumber(ARGV[3]) and known.callId ~= ARGV[2] then return 0 end
       end
       redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[4])
       redis.call("SET", KEYS[3], ARGV[3], "EX", 604800)
       return 1`,
      {
        keys: [routeKey(channel.guid), `federation:call-ended:${channel.guid}`, `federation:call-seen:${channel.guid}`],
        arguments: [JSON.stringify(stored), route.callId, String(route.generation), String(seconds)],
      },
    );
    if (accepted !== 1) throw unavailable();
  }

  /** Renew only the selected generation; a delayed publisher cannot recreate or replace a call. */
  private static async refresh(channel: any, route: PrivateCallRoute): Promise<boolean> {
    const refreshed = await storage.client.eval(
      `local current = redis.call("GET", KEYS[1])
       if not current or cjson.decode(current).callId ~= ARGV[1] then return 0 end
       redis.call("EXPIRE", KEYS[1], 900)
       return 1`,
      { keys: [routeKey(channel.guid)], arguments: [route.callId] },
    );
    return refreshed === 1;
  }

  private static async forget(channel: any, route: PrivateCallRoute): Promise<boolean> {
    const ended = await storage.client.eval(
      `local current = redis.call("GET", KEYS[1])
       if not current or cjson.decode(current).callId ~= ARGV[1] then return 0 end
       redis.call("DEL", KEYS[1])
       redis.call("SET", KEYS[2], ARGV[1], "EX", 604800)
       return 1`,
      { keys: [routeKey(channel.guid), `federation:call-ended:${channel.guid}`], arguments: [route.callId] },
    );
    return ended === 1;
  }

  /**
   * Only the owner calls this, after checking the signed actor's membership and connect permission.
   * A new call is hosted where the caller asks, if that is the instance of someone in the
   * conversation with a voice server of its own, and otherwise on the caller's own instance. A call
   * already reserved keeps its host.
   */
  static async reserve(
    channel: any,
    user: any,
    requestedHost?: string,
  ): Promise<PrivateCallRoute & { started: boolean }> {
    if (channel.instanceId || channel.serverId) throw unavailable();
    return withLock(`call:${channel.guid}`, async () => {
      const existing = await this.get(channel);
      if (existing) return { ...existing, started: false };
      const live = await storage.channelLive.getChannelLive(channel.id);
      let continuingLocal = false;
      if (live?.users.length) {
        // Preserve genuinely running pre-upgrade/local rooms, not stale user
        // snapshots left behind by an expired lease or delayed typing write.
        const rooms = require("../services/livekitRoom").default as typeof import("../services/livekitRoom").default;
        continuingLocal = (await rooms.getClient().listRooms([channel.guid])).some((room) => room.numParticipants > 0);
        if (continuingLocal && !(await storage.channelLive._getChannelLive(channel.id))?.encryptionKey)
          throw unavailable();
      }
      if (!continuingLocal) await storage.channelLive.clearChannelLivekitData(channel.id);
      const hostDomain = continuingLocal
        ? FederationPolicy.localDomain()
        : await this.chooseHost(channel, user, requestedHost);
      if (!FederationPolicy.isLocal(hostDomain)) {
        FederationPolicy.assertAllowed(hostDomain);
        if (!(await InstanceRegistry.getByDomain(hostDomain))?.livekitServerUrl) throw unavailable();
      }
      const route = {
        callId: crypto.randomUUID(),
        generation: Number(
          await storage.client.eval(
            // a lapsed counter restarts from the clock, still above any generation before it
            `local next = math.max(tonumber(redis.call("GET", KEYS[1]) or 0) + 1, tonumber(ARGV[1]))
           redis.call("SET", KEYS[1], next, "EX", 604800)
           return next`,
            { keys: [`federation:call-generation:${channel.guid}`], arguments: [String(Date.now())] },
          ),
        ),
        hostDomain,
        initiatorGuid: user.guid,
        encryptionKey: await storage.channelLive.getOrGenerateEncryptionKey(channel.id, channel.guid),
      };
      // Each host has its own clock; ordering starts anew for this call ID.
      await storage.deleteRedis(`federation:voice-version:${channel.guid}`);
      await this.remember(channel, route);
      return { ...route, started: !continuingLocal };
    });
  }

  /** The host for a new call: the one asked for when it is someone's instance in the conversation. */
  private static async chooseHost(channel: any, user: any, requested?: string): Promise<string> {
    const own = guidInstance(user.guid)!;
    if (!requested || requested === own) return own;
    const members = await ChannelMemberService.getUserIdsByChannelId(channel.id);
    const instances = new Set(
      (await database.User.findAll({ where: { id: members }, attributes: ["guid"] })).map((member: any) =>
        guidInstance(member.guid)!,
      ),
    );
    if (!instances.has(requested)) {
      throw new ApplicationError(
        "invalid_parameters",
        "Calls can only be hosted by an instance in the conversation.",
        400,
      );
    }
    return requested;
  }

  static async resolve(channel: any, user: any, host?: string) {
    if (!channel.instanceId) return this.reserve(channel, user, host);
    const owner = guidInstance(channel.guid)!;
    FederationPolicy.assertAllowed(owner);
    return FederationClient.request(owner, "POST", "/voice/route", {
      actor: user.guid,
      body: { channelGuid: channel.guid, ...(host ? { host } : {}) },
      expect: "voiceRoute",
    });
  }

  /** A host verifies every join against the owner, so stale membership copies cannot admit removed users. */
  static async authorizeHost(channel: any, user: any, callId: string): Promise<PrivateCallRoute> {
    let route: PrivateCallRoute | null;
    if (channel.instanceId) {
      route = await FederationClient.request(guidInstance(channel.guid)!, "POST", "/voice/verify", {
        body: { channelGuid: channel.guid, userGuid: user.guid, callId },
        expect: "voiceRoute",
      });
    } else {
      await VoiceAfkService.assertAccess(channel, user.id);
      route = await this.get(channel);
    }
    if (!route || route.callId !== callId || !FederationPolicy.isLocal(route.hostDomain)) throw unavailable();
    await withLock(`call:${channel.guid}`, () => this.remember(channel, route!, 900));
    return route;
  }

  /** Server-only verification endpoint: the selected host can ask about a particular current member. */
  static async verify(channel: any, domain: string, userGuid: string, callId: string) {
    const route = await this.get(channel);
    const user = await database.User.findOne({ where: { guid: userGuid } });
    if (!route || route.callId !== callId || route.hostDomain !== domain || !user) {
      throw new ApplicationError("insufficient_permissions", "This instance does not host the call.", 403);
    }
    await VoiceAfkService.assertAccess(channel, user.id);
    return { ...route, started: false };
  }

  /** `host` is the instance the caller would like a new call hosted on; see `reserve`. */
  static async token(user: any, channel: any, parentGuid: string, client: IClientKind, host?: string) {
    const route = await this.resolve(channel, user, host);
    if (channel.instanceId) await withLock(`call:${channel.guid}`, () => this.remember(channel, route, 86400));
    const controller = require("../controllers/livekit").default as typeof import("../controllers/livekit").default;
    let value;
    if (FederationPolicy.isLocal(route.hostDomain)) {
      const issued = await withLock(`call:${channel.guid}`, async () => {
        await this.remember(channel, route, 900);
        return controller.issueToken(user, channel, parentGuid, client, route.encryptionKey, false);
      });
      if (!issued.ok)
        throw new ApplicationError(issued.code, issued.message ?? API_ERROR_MESSAGES[issued.code], issued.status);
      value = issued.value;
    } else {
      FederationPolicy.assertAllowed(route.hostDomain);
      value = await FederationClient.request(route.hostDomain, "POST", "/voice/token", {
        actor: user.guid,
        body: { channelGuid: channel.guid, callId: route.callId },
        expect: "voiceToken",
      });
      if (
        value.roomName !== channel.guid ||
        value.encryptionKey !== route.encryptionKey ||
        !(await InstanceRegistry.voiceServerFor(route.hostDomain, value.serverUrl))
      )
        throw unavailable();
    }
    if (await this.shouldRing(channel, user, route)) await controller.announceCall(user, channel);
    return value;
  }

  static async shouldRing(channel: any, user: any, route: PrivateCallRoute & { started: boolean }) {
    return (
      route.started ||
      (route.initiatorGuid === user.guid && !(await storage.channelLive.getChannelLive(channel.id))?.users.length)
    );
  }

  /** The channel owner delegates durable permission/deletion enforcement to this call's media host. */
  static async enforce(channelGuid: string, domain: string, callId: string, action: "reconcile" | "delete") {
    const channel = await database.Channel.findOne({ where: { guid: channelGuid } });
    const route = await this.get({ guid: channelGuid });
    if (
      guidInstance(channelGuid) !== domain ||
      !route ||
      route.callId !== callId ||
      !FederationPolicy.isLocal(route.hostDomain) ||
      channel?.serverId
    ) {
      throw new ApplicationError("insufficient_permissions", "This instance does not host the call.", 403);
    }
    const rooms = require("../services/livekitRoom").default as typeof import("../services/livekitRoom").default;
    if (action === "delete") await rooms.deleteRoom(channelGuid);
    else if (channel) {
      if (!(await rooms.reconcilePermissions({ id: channel.id })))
        throw new ApplicationError("federation_instance_unreachable", "Call enforcement awaits retry.", 503);
    }
  }

  /** Resolve indicators through the same host as the media, without creating a new call. */
  static async host(channel: any): Promise<string> {
    const route = await this.get(channel);
    return route?.hostDomain ?? guidInstance(channel.guid)!;
  }

  /** Host snapshots go via the owner; only it can publish authoritative channel activities. */
  static async publishLive(channel: any, finished = false): Promise<void> {
    const route = await this.get(channel);
    if (!route || !FederationPolicy.isLocal(route.hostDomain)) return;
    const record = await storage.channelLive.getChannelLive(channel.id);
    if (!finished && !(await this.refresh(channel, route))) return;
    if (channel.instanceId) {
      const live: IFederatedChannelLive = {
        version: record?.lastUpdated ?? Date.now(),
        users: (record?.users ?? []).map((user) => ({
          userGuid: user.guid,
          username: user.username,
          isMuted: !!user.isMuted,
          isDeaf: !!user.isDeaf,
          isAfk: !!user.isAfk,
          streams: user.streams ?? [],
        })),
      };
      await FederationClient.request(guidInstance(channel.guid)!, "POST", "/voice/live", {
        body: { channelGuid: channel.guid, callId: route.callId, live, finished },
      });
    }
    if (finished && (await this.forget(channel, route)) && channel.instanceId) {
      const channels = require("./channels").default as typeof import("./channels").default;
      await channels.releaseHostedCopy(channel.guid);
    }
  }

  static async receiveLive(
    channel: any,
    domain: string,
    callId: string,
    live: IFederatedChannelLive,
    finished: boolean,
  ) {
    return withLock(`call:${channel.guid}`, () => this.receiveLiveLocked(channel, domain, callId, live, finished));
  }

  private static async receiveLiveLocked(
    channel: any,
    domain: string,
    callId: string,
    live: IFederatedChannelLive,
    finished: boolean,
  ) {
    const route = await this.get(channel);
    if (!route || route.callId !== callId || route.hostDomain !== domain || (finished && live.users.length)) {
      throw new ApplicationError("insufficient_permissions", "This instance does not host the call.", 403);
    }
    const previousVersion = await storage.client.get(`federation:voice-version:${channel.guid}`);
    if (previousVersion && Number(previousVersion) >= live.version) return;
    // A host can report only current members, even while its cached member list is stale.
    const users = await database.User.findAll({ where: { guid: live.users.map((user) => user.userGuid) } });
    for (const user of users) {
      if (!(await ChannelMemberService.checkMembership(channel.id, user.id))) {
        throw new ApplicationError("insufficient_permissions", "The call contains a non-member.", 403);
      }
    }
    if (users.length !== live.users.length) throw unavailable();
    if (!(await this.refresh(channel, route))) return;
    const voice = require("./voice").default as typeof import("./voice").default;
    await voice.applyLiveToChannel(channel, live);
    if (finished) {
      await this.forget(channel, route);
      await storage.channelLive.clearChannelLivekitData(channel.id);
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_CALL_CANCELLED, {
        channelId: channel.id,
        channelGuid: channel.guid,
        callerId: null,
      });
    }
  }
}
