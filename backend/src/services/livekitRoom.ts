import { RoomServiceClient, TrackSource, type ParticipantInfo } from "livekit-server-sdk";
import { Op, type Transaction } from "sequelize";
import {
  CLIENT_KIND_ATTRIBUTE,
  ClientKind,
  hasChannelPermission,
  parseClientKind,
  SocketEventType,
  VoiceDisconnectReason,
  type IChannelLiveUser,
  type IStreamMeta,
  guidInstance,
} from "@refract-chat/sdk";

import { LIVEKIT_API_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET } from "../lib/const";
import { appLogger } from "../middleware/logging";
import database from "../../models";
import PermissionService from "./permission";
import UserService from "./user";
import SocketService from "./socket";
import { accountAccessError } from "./session";
import { ApplicationError } from "../lib/applicationError";
import storage from "../redis/redis";
import FederationCall from "../federation/call";
import FederationPolicy from "../federation/policy";
import FederationClient from "../federation/client";
import { withLock } from "../redis/locks";
import ActivityService from "./activity";
import BotAccessService from "./botAccess";

let client: RoomServiceClient | null = null;
const { VoiceEnforcement, UserToken, User, Channel } = database;
const missing = (error: any) => error?.code === "not_found";

/** a live record for a room the voice server no longer has is only cleared once it is this old */
const STALE_LIVE_GRACE_MS = 60_000;

const STREAM_TYPES: Partial<Record<TrackSource, IStreamMeta["streamType"]>> = {
  [TrackSource.MICROPHONE]: "audio",
  [TrackSource.CAMERA]: "webcam",
  [TrackSource.SCREEN_SHARE]: "screen",
};

/** the app a participant joined from, which their token named: only the mobile app is marked */
export function participantClient(participant: Partial<Pick<ParticipantInfo, "attributes">> | null | undefined) {
  const client = parseClientKind(participant?.attributes?.[CLIENT_KIND_ATTRIBUTE]);
  return client === ClientKind.MOBILE ? { client } : {};
}

/** A participant as the channel's live record lists them, from what the voice server reports. */
export function liveUserFromParticipant(
  user: { id: number; guid: string; username: string; isBot?: boolean; displayName?: string | null },
  participant: Pick<ParticipantInfo, "tracks"> & Partial<Pick<ParticipantInfo, "attributes">>,
): IChannelLiveUser {
  const streams: IStreamMeta[] = [];
  let microphone: { muted: boolean } | undefined;
  for (const track of participant.tracks ?? []) {
    const streamType = STREAM_TYPES[track.source];
    if (!streamType || streams.some((stream) => stream.streamType === streamType)) continue;
    if (streamType === "audio") microphone = track;
    streams.push({ streamType, streamData: { trackSid: track.sid } });
  }
  return {
    id: user.id,
    guid: user.guid as IChannelLiveUser["guid"],
    username: user.isBot && user.displayName ? user.displayName : user.username,
    ...(user.isBot ? { isBot: true } : {}),
    isMuted: !microphone || microphone.muted,
    isDeaf: false,
    streams,
    ...participantClient(participant),
  };
}
const details = (record: any): any => {
  try {
    return JSON.parse(record.deviceInfo || "{}");
  } catch {
    return {};
  }
};

/** Server-side control of LiveKit rooms. Room names are channel guids; identities are user guids. */
export default class LivekitRoomService {
  static getClient(): RoomServiceClient {
    if (!LIVEKIT_API_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) throw new Error("Voice service is unavailable");
    return (client ??= new RoomServiceClient(LIVEKIT_API_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      requestTimeout: 5,
    }));
  }

  /** Transport boundary: callers must persist a retry before invoking removal. */
  static async removeParticipant(roomName: string, identity: string): Promise<boolean> {
    try {
      try {
        // with token_revocation on, every token LiveKit gave them for this room before now, the
        // ones it refreshed included, is refused from here on: they can't reconnect with one
        await this.getClient().removeParticipant(roomName, identity, {
          revokeTokenTs: BigInt(Math.floor(Date.now() / 1000)),
        });
      } catch (error: any) {
        // refused before anyone is removed when our clocks differ by over a minute: removing
        // them matters more, and LiveKit then revokes up to a minute before its own now
        if (error?.code !== "invalid_argument" || !/revoke/i.test(error?.message ?? "")) throw error;
        appLogger.warn("[livekit] the voice server's clock is over a minute from ours; removing anyway", {
          roomName,
          identity,
        });
        await this.getClient().removeParticipant(roomName, identity);
      }
      return true;
    } catch (error) {
      if (missing(error)) return true;
      appLogger.warn("[livekit] participant removal will be retried", { roomName, identity });
      return false;
    }
  }

  /** Persisted jobs survive API restarts and LiveKit outages. */
  static async deleteRoom(roomName: string): Promise<boolean> {
    const job = await VoiceEnforcement.create({ action: "delete", roomName, nextAttemptAt: new Date() });
    if (!(await this.execute(job))) this.pending();
    return true;
  }

  /** Revoke replay tokens with a channel deletion, then end its call after commit. */
  static async prepareChannelDeletion(channelId: number, roomName: string, transaction: Transaction) {
    const tokens = await UserToken.findAll({ where: { tokenType: "LIVEKIT" }, transaction });
    const selected = tokens.filter((token: any) => details(token).channelGuid === roomName);
    const live = await storage.channelLive.getChannelLive(channelId);
    const users = new Set<number>([
      ...selected.map((token: any) => token.userId as number),
      ...(live?.users.map((user) => user.id) ?? []),
    ]);
    if (selected.length) await UserToken.destroy({ where: { id: selected.map((token) => token.id) }, transaction });
    const job = users.size
      ? await VoiceEnforcement.create({ action: "delete", roomName, nextAttemptAt: new Date() }, { transaction })
      : null;
    return async () => {
      // The channel is already gone. A provider outage keeps its durable retry,
      // without presenting a committed deletion as a failed request.
      if (job) {
        try {
          await this.execute(job);
        } catch {
          appLogger.warn("[livekit] deleted channel awaits voice cleanup", { channelId });
        }
      }
      try {
        await storage.channelLive.clearChannelLivekitData(channelId);
        for (const userId of users)
          await SocketService.emitToUser(userId, SocketEventType.VOICE_DISCONNECTED, { channelId });
      } catch {
        appLogger.warn("[livekit] deleted channel notification unavailable", { channelId });
      }
    };
  }

  private static pending(): never {
    throw new ApplicationError(
      "internal_server_error",
      "The voice service has not confirmed disconnection. Any saved access changes remain in effect, and disconnection will be retried automatically.",
      503,
    );
  }

  /**
   * A newer removal covers everything an older one for the same identity did,
   * so it replaces them. Otherwise a participant LiveKit cannot remove, such as
   * one left on a node that has since restarted, gains a job every reconcile.
   */
  private static async createRemoval(roomName: string, identity: string) {
    await VoiceEnforcement.destroy({ where: { action: "remove", roomName, identity, tokenGuids: null } });
    return VoiceEnforcement.create({ action: "remove", roomName, identity, nextAttemptAt: new Date() });
  }

  static async disconnectParticipant(roomName: string, identity: string, userId: number, channelId: number) {
    const job = await this.createRemoval(roomName, identity);
    const tokens = await UserToken.findAll({ where: { userId, tokenType: "LIVEKIT" } });
    const ids = tokens.filter((token: any) => details(token).channelGuid === roomName).map((token: any) => token.id);
    if (ids.length) await UserToken.destroy({ where: { id: ids } });
    const complete = await this.execute(job);
    await SocketService.emitToUser(userId, SocketEventType.VOICE_DISCONNECTED, { channelId });
    if (!complete) this.pending();
  }

  /** Called after an application session, password, or account is revoked. */
  static async revokeUserSessions(userId: number, sessionGuid?: string) {
    const attempt = await database.sequelize.transaction((transaction: Transaction) =>
      this.prepareUserSessionRevocation(userId, sessionGuid, transaction),
    );
    return attempt();
  }

  /** Store revocations in the credential transaction, then enforce only after commit. */
  static async prepareUserSessionRevocation(
    userId: number,
    sessionGuid?: string,
    transaction?: Transaction,
  ): Promise<() => Promise<boolean>> {
    const tokens = await UserToken.findAll({ where: { userId, tokenType: "LIVEKIT" }, transaction });
    const selected = tokens.filter((token: any) => !sessionGuid || details(token).sessionGuid === sessionGuid);
    const rooms = new Map<string, any>();
    for (const token of selected) {
      const data = details(token);
      if (data.channelGuid && data.userGuid) {
        const room = rooms.get(data.channelGuid) ?? { ...data, tokenGuids: [] };
        room.tokenGuids.push(token.guid);
        rooms.set(data.channelGuid, room);
      }
    }
    // Persist all work before deleting authorisations, even when LiveKit is offline.
    const jobs = await VoiceEnforcement.bulkCreate(
      [...rooms].map(([roomName, data]) => ({
        action: "remove",
        roomName,
        identity: data.userGuid,
        tokenGuids: sessionGuid ? JSON.stringify(data.tokenGuids) : null,
        nextAttemptAt: new Date(),
      })),
      { transaction },
    );
    if (selected.length)
      await UserToken.destroy({ where: { id: selected.map((token: any) => token.id) }, transaction });
    return async () => {
      let complete = true;
      for (const job of jobs) {
        try {
          if (!(await this.execute(job))) complete = false;
        } catch {
          complete = false;
          appLogger.warn("[livekit] persisted revocation awaits retry", { jobId: job.id });
        }
      }
      // The caller already disconnects the revoked application's session room.
      // A user-wide voice event here would also eject their other valid devices.
      if (!sessionGuid)
        for (const data of rooms.values()) {
          try {
            await SocketService.emitToUser(userId, SocketEventType.VOICE_DISCONNECTED, { channelId: data.channelId });
          } catch {
            appLogger.warn("[livekit] revoked voice notification unavailable", { userId, channelId: data.channelId });
          }
        }
      // Credential changes have committed. Persisted retries must not make a
      // successfully changed password appear to have failed.
      return complete;
    };
  }

  /**
   * A renewed sign-in gets a new session while its call stays on the one it joined with, so a
   * session that has run out still holds its call for as long as its sign-in lives. Ending the
   * sign-in deletes the session, so this never outlasts a revocation.
   */
  private static async voiceParentLive(parent: any): Promise<boolean> {
    if (new Date(parent.expiresAt) > new Date()) return true;
    if (parent.tokenType !== "SESSION" || !parent.parentGuid) return false;
    const login = await UserToken.findOne({
      where: {
        guid: parent.parentGuid,
        tokenType: "REFRESH",
        userId: parent.userId,
        expiresAt: { [Op.gt]: new Date() },
      },
      attributes: ["id"],
    });
    return !!login;
  }

  /** Evaluate fresh permissions; Redis caches never decide ongoing voice access. */
  static async enforceParticipant(
    roomName: string,
    participant: Pick<ParticipantInfo, "identity" | "metadata" | "permission"> & { sid?: string },
  ): Promise<boolean> {
    if (participant.sid) {
      // Signed webhooks can arrive after the identity was reused by a newer
      // connection. Never apply a historical connection's grants to that one.
      let current: ParticipantInfo;
      try {
        current = await this.getClient().getParticipant(roomName, participant.identity);
      } catch (error) {
        if (missing(error)) return false;
        throw error;
      }
      if (current.sid !== participant.sid) return false;
      participant = current;
    }
    const channel = await Channel.findOne({ where: { guid: roomName } });
    const user = await User.findOne({ where: { guid: participant.identity } });
    // a bot this instance keeps; someone from elsewhere is held to what any member from there is
    const ownBot = !!user?.isBot && !user.instanceId;
    let metadata: any = {};
    try {
      metadata = JSON.parse(participant.metadata || "{}");
    } catch {
      /* invalid metadata fails closed */
    }
    const voiceToken =
      typeof metadata.voiceTokenGuid === "string"
        ? await UserToken.findOne({ where: { guid: metadata.voiceTokenGuid, tokenType: "LIVEKIT" } })
        : null;
    const data = voiceToken ? details(voiceToken) : {};
    // someone from another instance holds a FEDERATED parent instead of a session,
    // and only they may: a local account's voice always hangs from a real session
    const parent =
      typeof data.sessionGuid === "string"
        ? await UserToken.findOne({
            where: {
              guid: data.sessionGuid,
              tokenType: ownBot ? "BOT" : user?.instanceId ? "FEDERATED" : "SESSION",
              userId: user?.id ?? -1,
            },
          })
        : null;
    let valid =
      channel &&
      user &&
      voiceToken &&
      voiceToken.userId === user.id &&
      data.channelGuid === roomName &&
      parent &&
      (await this.voiceParentLive(parent)) &&
      (ownBot
        ? !channel.instanceId &&
          channel.type === "SERVER_VOICE" &&
          !!(await BotAccessService.active(user.id, channel.serverId))
        : !accountAccessError(user, await UserService.getUserAuthMethods(user.id), false, { allowRemote: true }));
    // A private call can be hosted here while its membership authority is elsewhere.
    // Check that authority on every enforcement pass, including missed snapshots.
    if (valid && channel.instanceId && !channel.serverId) {
      const route = await FederationCall.get(channel);
      if (!route) valid = false;
      else {
        try {
          await FederationCall.authorizeHost(channel, user, route.callId);
        } catch (error) {
          if (error instanceof ApplicationError && (error.status === 403 || error.status === 404)) valid = false;
          else throw error;
        }
      }
    }
    const permissions = valid ? await PermissionService.getUserChannelPermissions(channel.id, user.id, true) : 0n;
    if (!valid || !hasChannelPermission(permissions, "view_channel") || !hasChannelPermission(permissions, "connect")) {
      const job = await this.createRemoval(roomName, participant.identity);
      if (voiceToken) await voiceToken.destroy();
      if (!(await this.execute(job))) this.pending();
      if (user && channel)
        await SocketService.emitToUser(user.id, SocketEventType.VOICE_DISCONNECTED, { channelId: channel.id });
      return false;
    }
    const canPublishSources: TrackSource[] = [];
    if (hasChannelPermission(permissions, "speak")) canPublishSources.push(TrackSource.MICROPHONE);
    if (hasChannelPermission(permissions, "video")) canPublishSources.push(TrackSource.CAMERA);
    if (hasChannelPermission(permissions, "stream"))
      canPublishSources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
    // soundboard clips go out on a track of their own, with no source of their
    // own in livekit; anyone kept quiet by losing `speak` stays quiet here too
    if (hasChannelPermission(permissions, "speak") && hasChannelPermission(permissions, "use_soundboard"))
      canPublishSources.push(TrackSource.UNKNOWN);
    const permission = {
      canSubscribe: true,
      canPublish: canPublishSources.length > 0,
      canPublishSources,
      canPublishData: !ownBot,
      canUpdateMetadata: false,
    };
    const current = participant.permission;
    if (
      !current ||
      current.canSubscribe !== permission.canSubscribe ||
      current.canPublish !== permission.canPublish ||
      current.canPublishData !== permission.canPublishData ||
      current.canUpdateMetadata !== false ||
      JSON.stringify([...current.canPublishSources].sort()) !== JSON.stringify([...canPublishSources].sort())
    ) {
      // LiveKit applies source permissions atomically and unpublishes tracks
      // whose source is now denied; permitted tracks continue uninterrupted.
      await this.getClient().updateParticipant(roomName, participant.identity, { permission });
    }
    return true;
  }

  private static async reconcileRoom(roomName: string) {
    const participants = await this.getClient().listParticipants(roomName);
    for (const participant of participants) await this.enforceParticipant(roomName, participant);
  }

  /** When a connection began, in milliseconds: what decides the newest of one person's calls. */
  private static joinedAt(participant: { joinedAt?: bigint | number; joinedAtMs?: bigint | number }): bigint {
    const precise = BigInt(participant.joinedAtMs ?? 0);
    return precise > 0n ? precise : BigInt(participant.joinedAt ?? 0) * 1000n;
  }

  /** The room name settles a tie, so two calls joined together never each end the other. */
  private static startedBefore(a: { roomName: string; at: bigint }, b: { roomName: string; at: bigint }) {
    return a.at < b.at || (a.at === b.at && a.roomName < b.roomName);
  }

  /**
   * One call at a time for each person, whichever device it is on: the newest
   * connection keeps its call. LiveKit already does this within a room, where a
   * second device takes over the identity; across rooms nothing did, so a phone
   * and a desktop could sit in two channels at once.
   *
   * A client leaves its old call before joining the next, so an older connection
   * still in another room is another device's. Called once `joined` has been
   * authorised in `roomName`. Bots are not people at one device and are left
   * alone, and a call held on another instance's voice server is out of reach.
   */
  static async endOtherCalls(
    roomName: string,
    joined: { identity: string; joinedAt?: bigint | number; joinedAtMs?: bigint | number },
  ): Promise<void> {
    const user = await User.findOne({ where: { guid: joined.identity }, attributes: ["id", "isBot", "instanceId"] });
    if (!user || (user.isBot && !user.instanceId)) return;
    const mine = { roomName, at: this.joinedAt(joined) };
    for (const live of await storage.channelLive.listOccupiedChannels()) {
      if (live.channelGuid === roomName || !live.users.some((entry) => entry.id === user.id)) continue;
      let other: ParticipantInfo;
      try {
        other = await this.getClient().getParticipant(live.channelGuid, joined.identity);
      } catch (error) {
        // the record is behind the room (reconciling corrects it), or the call is on another voice server
        if (missing(error)) continue;
        throw error;
      }
      if (!this.startedBefore({ roomName: live.channelGuid, at: this.joinedAt(other) }, mine)) continue;
      await this.endReplacedCall(live.channelGuid, live.channelId, joined.identity, user.id);
    }
  }

  private static async endReplacedCall(roomName: string, channelId: number, identity: string, userId: number) {
    const job = await this.createRemoval(roomName, identity);
    try {
      // told before it is removed, so that device hangs up knowing why rather than finding itself thrown out
      await SocketService.emitToUser(userId, SocketEventType.VOICE_DISCONNECTED, {
        channelId,
        reason: VoiceDisconnectReason.JOINED_ELSEWHERE,
      });
    } catch {
      appLogger.warn("[livekit] replaced call notification unavailable", { userId, channelId });
    }
    // the job stays for the retry loop if the voice server did not confirm
    if (!(await this.execute(job))) appLogger.warn("[livekit] a replaced call awaits removal", { roomName, identity });
  }

  /**
   * The same rule from what the voice server itself lists, for a join whose
   * webhook never arrived: every identity found in more than one room keeps
   * its newest connection.
   */
  private static async endDuplicateCalls(rooms: Map<string, ParticipantInfo[]>) {
    const calls = new Map<string, { roomName: string; at: bigint }[]>();
    for (const [roomName, participants] of rooms) {
      for (const participant of participants) {
        const held = calls.get(participant.identity) ?? [];
        held.push({ roomName, at: this.joinedAt(participant) });
        calls.set(participant.identity, held);
      }
    }
    for (const [identity, held] of calls) {
      if (held.length < 2) continue;
      const user = await User.findOne({ where: { guid: identity }, attributes: ["id", "isBot", "instanceId"] });
      if (!user || (user.isBot && !user.instanceId)) continue;
      const newest = held.reduce((latest, call) => (this.startedBefore(latest, call) ? call : latest));
      for (const call of held) {
        if (call === newest) continue;
        const channel = await Channel.findOne({ where: { guid: call.roomName }, attributes: ["id"] });
        if (channel) await this.endReplacedCall(call.roomName, channel.id, identity, user.id);
      }
    }
  }

  /**
   * Write who is in the room into the channel's live record, and tell the
   * people who can see the channel when that changed. `listedAt` is when the
   * participants were read: a webhook that updated the record after that
   * knows better, and this round is skipped.
   */
  static async syncLiveParticipants(roomName: string, participants: ParticipantInfo[], listedAt?: number) {
    const channel = await Channel.findOne({
      where: { guid: roomName },
      attributes: ["id", "guid", "serverId", "instanceId"],
    });
    if (!channel) return;
    const identities = participants.map((participant) => participant.identity);
    const users = identities.length
      ? await User.findAll({
          where: { guid: identities },
          attributes: ["id", "guid", "username", "displayName", "isBot"],
        })
      : [];
    const byGuid = new Map<string, any>(users.map((user: any) => [user.guid, user]));
    const liveUsers = participants.flatMap((participant) => {
      const user = byGuid.get(participant.identity);
      return user ? [liveUserFromParticipant(user, participant)] : [];
    });
    const { live, changed } = await storage.channelLive.syncUsers(
      channel.id,
      channel.guid,
      channel.serverId,
      liveUsers,
      listedAt,
    );
    // Refresh the selected host lease even when the participants have not changed.
    if (!changed) await FederationCall.publishLive(channel);
    // and other instances' copies of who is in it, which run out on their own in a quiet call
    if (!changed && liveUsers.length) {
      const events = require("../federation/events").default as typeof import("../federation/events").default;
      await events.callStillRunning(channel);
    }
    if (changed)
      await SocketService.emitToChannel(channel.id, SocketEventType.CHANNEL_LIVE_UPDATED, {
        channelId: channel.id,
        channelGuid: channel.guid,
        channelLive: live,
      });
  }

  private static async execute(job: any): Promise<boolean> {
    try {
      const route = await FederationCall.get({ guid: job.roomName });
      if (
        (job.action === "reconcile" || job.action === "delete") &&
        route &&
        FederationPolicy.isLocal(guidInstance(job.roomName)) &&
        !FederationPolicy.isLocal(route.hostDomain)
      ) {
        await FederationClient.request(route.hostDomain, "POST", "/voice/enforce", {
          body: { channelGuid: job.roomName, callId: route.callId, action: job.action },
        });
        await job.destroy();
        return true;
      }
      const tokenGuids: string[] | null = job.tokenGuids ? JSON.parse(job.tokenGuids) : null;
      if (job.action === "remove" || job.action === "delete") {
        // Repeating this on retry closes a restart between persisting the job
        // and revoking its previously issued authorisations.
        const tokens = await UserToken.findAll({
          where: { tokenType: "LIVEKIT", createdAt: { [Op.lte]: job.createdAt } },
        });
        const ids = tokens
          .filter((token: any) => {
            const data = details(token);
            return (
              data.channelGuid === job.roomName &&
              (job.action === "delete" || data.userGuid === job.identity) &&
              (!tokenGuids || tokenGuids.includes(token.guid))
            );
          })
          .map((token: any) => token.id);
        if (ids.length) await UserToken.destroy({ where: { id: ids } });
      }
      if (job.action === "remove") {
        // A delayed kick must not disconnect a later, legitimately authorised
        // session using the same LiveKit identity.
        {
          let current: ParticipantInfo | null = null;
          try {
            current = await this.getClient().getParticipant(job.roomName, job.identity);
          } catch (error) {
            if (!missing(error)) throw error;
          }
          let currentGuid: string | undefined;
          try {
            currentGuid = JSON.parse(current?.metadata || "{}").voiceTokenGuid;
          } catch {
            /* remove invalid metadata */
          }
          if (tokenGuids && (!current || (currentGuid && !tokenGuids.includes(currentGuid)))) {
            if (current) await this.enforceParticipant(job.roomName, current);
            await job.destroy();
            return true;
          }
          const newer =
            currentGuid &&
            (await UserToken.findOne({
              where: { guid: currentGuid, tokenType: "LIVEKIT", createdAt: { [Op.gt]: job.createdAt } },
            }));
          if (newer && current && (await this.enforceParticipant(job.roomName, current))) {
            await job.destroy();
            return true;
          }
        }
        if (!(await this.removeParticipant(job.roomName, job.identity))) throw new Error("pending");
      } else if (job.action === "delete") await this.getClient().deleteRoom(job.roomName);
      else await this.reconcileRoom(job.roomName);
      await job.destroy();
      return true;
    } catch (error) {
      if (missing(error)) {
        await job.destroy();
        return true;
      }
      await job.update({
        attempts: job.attempts + 1,
        nextAttemptAt: new Date(Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(job.attempts, 6))),
      });
      appLogger.warn("[livekit] enforcement pending", {
        jobId: job.id,
        roomName: job.roomName,
        action: job.action,
        // a timeout means the API is unreachable; "no response from servers" is a participant on a dead node
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Called by every central permission invalidation helper, after the change
   * that prompted it has been saved. Unconfirmed enforcement stays persisted
   * for retry, so it is reported rather than thrown: failing here would make a
   * committed leave, kick or ownership transfer look to the client as though
   * it had not happened.
   */
  static async reconcilePermissions(where: { serverId?: number; id?: number }, userId?: number): Promise<boolean> {
    const channels = await Channel.findAll({ where, attributes: ["id", "guid"] });
    // A human's changed authority also changes every bot they approved.
    const affectedUsers = userId
      ? [
          userId,
          ...(
            await database.ServerBot.findAll({
              where: { authorizedBy: userId, deletedAt: null },
              attributes: ["userId"],
            })
          ).map((bot) => bot.userId),
        ]
      : undefined;
    const tokens = await UserToken.findAll({
      where: { tokenType: "LIVEKIT", ...(affectedUsers ? { userId: affectedUsers } : {}) },
    });
    const tokenRooms = new Set(tokens.map((token: any) => details(token).channelGuid));
    let complete = true;
    for (const channel of channels) {
      const live = await storage.channelLive.getChannelLive(channel.id);
      if (
        !tokenRooms.has(channel.guid) &&
        !live?.users.some((user) => !affectedUsers || affectedUsers.includes(user.id))
      )
        continue;
      const [job] = await VoiceEnforcement.findOrCreate({
        where: { action: "reconcile", roomName: channel.guid },
        defaults: { nextAttemptAt: new Date() },
      });
      if (!(await this.execute(job))) complete = false;
    }
    if (!complete) appLogger.warn("[livekit] permission reconcile pending retry", { where, userId });
    return complete;
  }

  static async retryPending() {
    const jobs = await VoiceEnforcement.findAll({
      where: { nextAttemptAt: { [Op.lte]: new Date() } },
      order: [["id", "ASC"]],
      limit: 100,
    });
    for (const job of jobs) await this.execute(job);
  }

  /** Reconciliation repairs missed webhooks and changes made by another API worker. */
  static async reconcileActiveRooms() {
    const rooms = await this.getClient().listRooms();
    const listed = new Map<string, ParticipantInfo[]>();
    for (const room of rooms) {
      await FederationCall.rememberRoom({ guid: room.name }, room.sid);
      const [job] = await VoiceEnforcement.findOrCreate({
        where: { action: "reconcile", roomName: room.name },
        defaults: { nextAttemptAt: new Date() },
      });
      await this.execute(job);
      // read again after enforcement, so anyone it removed is not listed
      try {
        const listedAt = Date.now();
        const participants = await this.getClient().listParticipants(room.name);
        listed.set(room.name, participants);
        await this.syncLiveParticipants(room.name, participants, listedAt);
      } catch (error) {
        if (!missing(error)) appLogger.warn("[livekit] could not refresh who is in a call", { roomName: room.name });
      }
    }
    try {
      await this.endDuplicateCalls(listed);
    } catch (error) {
      appLogger.warn("[livekit] could not end a person's older calls", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await this.clearFinishedRooms(new Set(rooms.map((room) => room.name)));
  }

  /**
   * A room that closed without its webhook reaching us would list its last
   * participants until the record expired. One the voice server no longer
   * has, and that nothing has touched for a while, is cleared - the grace
   * period keeps a join that raced the room listing from being wiped.
   */
  static async clearFinishedRooms(openRooms: Set<string>) {
    const cutoff = Date.now() - STALE_LIVE_GRACE_MS;
    for (const live of await storage.channelLive.listOccupiedChannels()) {
      if (openRooms.has(live.channelGuid) || live.lastUpdated > cutoff) continue;
      await withLock(`call:${live.channelGuid}`, async () => {
        const current = await storage.channelLive.getChannelLive(live.channelId);
        if (!current || current.lastUpdated > cutoff) return;
        const channel = await Channel.findByPk(live.channelId);
        if (channel && !FederationPolicy.isLocal(await FederationCall.host(channel))) return;
        await storage.channelLive.clearChannelLivekitData(live.channelId);
        await ActivityService.end(live.channelId);
        await SocketService.emitToChannel(live.channelId, SocketEventType.CHANNEL_ROOM_FINISHED, {
          channelId: live.channelId,
          channelGuid: live.channelGuid,
        });
      });
    }
  }

  static startEnforcement(): NodeJS.Timeout {
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      try {
        await this.retryPending();
        await this.reconcileActiveRooms();
      } catch (error) {
        // name the address and the failure: an unreachable LIVEKIT_API_URL
        // otherwise reads exactly like a LiveKit outage
        appLogger.warn("[livekit] reconciliation unavailable; access remains pending", {
          url: LIVEKIT_API_URL,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        running = false;
      }
    };
    void run();
    const timer = setInterval(() => {
      void run();
    }, 10_000);
    timer.unref();
    return timer;
  }
}
