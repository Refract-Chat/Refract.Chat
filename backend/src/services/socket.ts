import { Server } from "socket.io";
import { FriendshipStatus, SocketEventType, hasChannelPermission } from "@refract-chat/sdk";
import { appLogger } from "../middleware/logging";
import { Op } from "sequelize";

import database from "../../models";
const { User, Friendship, Channel, ChannelMember, Server: ServerModel, ServerMember } = database;

import PermissionService from "./permission";
import BotAccessService from "./botAccess";
import { activeMobilePlatform } from "../lib/mobilePresence";
import { applyStatusMasks, carriesUserStatus } from "../lib/responseHelper";
import redisStorage from "../redis/redis";

const BOT_CHANNEL_EVENTS = new Set<string>([
  SocketEventType.CHANNEL_TYPING,
  SocketEventType.CHANNEL_MESSAGE_ADDED,
  SocketEventType.CHANNEL_MESSAGE_UPDATED,
  SocketEventType.CHANNEL_MESSAGE_DELETED,
  SocketEventType.CHANNEL_MESSAGES_VISIBILITY_CHANGED,
  SocketEventType.CHANNEL_MESSAGE_PINNED,
  SocketEventType.CHANNEL_MESSAGE_UNPINNED,
  SocketEventType.CHANNEL_MESSAGE_REACTION_ADDED,
  SocketEventType.CHANNEL_MESSAGE_REACTION_REMOVED,
  SocketEventType.CHANNEL_MESSAGE_POLL_UPDATED,
]);
const BOT_VOICE_EVENTS = new Set<string>([
  SocketEventType.CHANNEL_ROOM_STARTED,
  SocketEventType.CHANNEL_ROOM_FINISHED,
  SocketEventType.CHANNEL_PARTICIPANT_JOINED,
  SocketEventType.CHANNEL_PARTICIPANT_LEFT,
  SocketEventType.CHANNEL_LIVE_UPDATED,
  SocketEventType.CHANNEL_USER_AUDIO_START,
  SocketEventType.CHANNEL_USER_AUDIO_STOP,
  SocketEventType.CHANNEL_USER_WEBCAM_START,
  SocketEventType.CHANNEL_USER_WEBCAM_STOP,
  SocketEventType.CHANNEL_USER_SCREEN_START,
  SocketEventType.CHANNEL_USER_SCREEN_STOP,
]);

// track online users in memory (socket id -> user id mapping)
const connectedUsers = new Map<string, string>();

// user id -> socket ids mapping (users can have multiple connections)
const userSockets = new Map<number, Set<string>>();

// io instance (set by server or tests)
let ioInstance: Server | null = null;

// required when used: federation's own modules emit through this one
const federationEvents = () => require("../federation/events").default as typeof import("../federation/events").default;

export default class SocketService {
  private static async emitWithStatusPrivacy(userIds: number[], event: string, data: any): Promise<void> {
    if (!userIds.length) return;
    const io = this.getIO();
    if (!carriesUserStatus(data)) {
      io.to(userIds.map(this.userRoom)).emit(event, data);
      return;
    }
    const UserPeerSettingService = require("./userPeerSetting").default as typeof import("./userPeerSetting").default;
    for (const userId of userIds) {
      const masks = await UserPeerSettingService.getMasksForViewer(userId);
      io.to(this.userRoom(userId)).emit(event, applyStatusMasks(data, masks));
    }
  }

  static setIO(io: Server) {
    ioInstance = io;
  }

  private static getIO(): Server {
    if (!ioInstance) throw new Error("socket service not initialized");
    return ioInstance;
  }

  static addUserSocket(userId: number, socketId: string, io = ioInstance) {
    if (!userSockets.has(userId)) {
      userSockets.set(userId, new Set());
    }
    userSockets.get(userId)!.add(socketId);
    connectedUsers.set(socketId, userId.toString());
    const socket = io?.sockets.sockets.get(socketId);
    if (socket?.data.isBot) socket.join(SocketService.botRoom(userId));
    else {
      socket?.join(SocketService.userRoom(userId));
      socket?.join("audience:human");
      // read by socket auth, so server events reach it from the moment it connects
      socket?.join(((socket.data.serverIds ?? []) as number[]).map((serverId) => SocketService.serverRoom(serverId)));
    }
  }

  static userRoom(userId: number) {
    return `user:${userId}`;
  }
  static sessionRoom(guid: string) {
    return `session:${guid}`;
  }

  static botRoom(userId: number) {
    return `bot:${userId}`;
  }

  /** every connected person in a server; bots are told through their channels, as before */
  static serverRoom(serverId: number) {
    return `server:${serverId}`;
  }

  /** the servers a user is in, which their connections follow; read by socket auth before connecting */
  static async memberServerIds(userId: number): Promise<number[]> {
    return (await ServerMember.findAll({ where: { userId }, attributes: ["serverId"] })).map((row) => row.serverId);
  }

  /**
   * After connecting: membership is read again, so a join or removal that
   * landed between socket auth's read and now is not missed.
   */
  static async recheckServerRooms(userId: number, socketId: string, io = ioInstance) {
    const socket = io?.sockets.sockets.get(socketId);
    if (!socket || socket.data.isBot) return;
    const now = new Set(await this.memberServerIds(userId));
    const held = (socket.data.serverIds ?? []) as number[];
    held.filter((serverId) => !now.has(serverId)).forEach((serverId) => socket.leave(this.serverRoom(serverId)));
    socket.join([...now].map((serverId) => this.serverRoom(serverId)));
    socket.data.serverIds = [...now];
  }

  /**
   * Bring these users' connections in line with their membership of a server,
   * as the database now has it: in its room if they are a member, out of it if
   * not. Called after any membership change has committed.
   */
  static async syncServerRoom(serverId: number, userIds: number[]) {
    if (!ioInstance || userIds.length === 0) return;
    const ids = [...new Set(userIds)];
    const members = new Set<number>(
      (await ServerMember.findAll({ where: { serverId, userId: ids }, attributes: ["userId"] })).map(
        (row) => row.userId,
      ),
    );
    const room = this.serverRoom(serverId);
    const joining = ids.filter((userId) => members.has(userId)).map(this.userRoom);
    const leaving = ids.filter((userId) => !members.has(userId)).map(this.userRoom);
    if (joining.length) ioInstance.in(joining).socketsJoin(room);
    if (leaving.length) ioInstance.in(leaving).socketsLeave(room);
  }

  /** a deleted server: nobody follows it any more */
  static closeServerRoom(serverId: number) {
    const room = this.serverRoom(serverId);
    ioInstance?.in(room).socketsLeave(room);
  }

  static disconnectUser(userId: number): void {
    const rooms = [this.userRoom(userId), this.botRoom(userId)];
    ioInstance?.to(rooms).emit("session:revoked", { reason: "credentials_changed" });
    ioInstance?.in(rooms).disconnectSockets(true);
  }

  static disconnectSession(guid: string): void {
    ioInstance?.to(this.sessionRoom(guid)).emit("session:revoked", { reason: "session_revoked" });
    ioInstance?.in(this.sessionRoom(guid)).disconnectSockets(true);
  }

  static emitInstanceSettingsChanged(): void {
    // A notification only; clients fetch the public projection, never the key.
    ioInstance?.to("audience:human").emit(SocketEventType.INSTANCE_SETTINGS_CHANGED, {});
  }

  /** every connected client; only for news that is public anyway, such as an instance badge changing */
  static emitToEveryone(event: string, data: any): void {
    ioInstance?.to("audience:human").emit(event, data);
  }

  static removeUserSocket(socketId: string): { userId: number; isLastSocket: boolean } | null {
    const userId = connectedUsers.get(socketId);
    if (userId) {
      const userSocketSet = userSockets.get(parseInt(userId));
      if (userSocketSet) {
        userSocketSet.delete(socketId);
        const isLastSocket = userSocketSet.size === 0;
        if (isLastSocket) {
          userSockets.delete(parseInt(userId));
        }
        connectedUsers.delete(socketId);
        return { userId: parseInt(userId), isLastSocket };
      }
    }
    connectedUsers.delete(socketId);
    return null;
  }

  /** the given users that have at least one socket open, in the order given */
  static async getConnectedUserIds(userIds: number[]): Promise<number[]> {
    if (!ioInstance || userIds.length === 0) return [];
    const sockets = await ioInstance.in(userIds.flatMap((id) => [this.userRoom(id), this.botRoom(id)])).fetchSockets();
    const online = new Set(sockets.map((socket) => Number(socket.data.userId)));
    return Array.from(new Set(userIds)).filter((id) => online.has(id));
  }

  /**
   * When each user last touched any client they have connected, as reported
   * by `client:active` (and connecting, which counts). Users with nothing
   * connected are absent. Bots are not people at a keyboard and never count.
   */
  static async getLastActiveAt(userIds: number[]): Promise<Map<number, number>> {
    const lastActive = new Map<number, number>();
    if (!ioInstance || userIds.length === 0) return lastActive;
    const sockets = await ioInstance.in([...new Set(userIds)].map((id) => this.userRoom(id))).fetchSockets();
    for (const socket of sockets) {
      const userId = Number(socket.data.userId);
      const at = Number(socket.data.lastActiveAt) || 0;
      if (!socket.data.isBot && at > (lastActive.get(userId) ?? -1)) lastActive.set(userId, at);
    }
    return lastActive;
  }

  static async getMobilePlatform(userId: number) {
    if (!ioInstance) return null;
    const sockets = await ioInstance.in(this.userRoom(userId)).fetchSockets();
    if (!sockets.length) return null;
    const lastDevice = await redisStorage.userLive.getLastActiveDevice(userId);
    return activeMobilePlatform([...sockets.map((socket) => socket.data), ...(lastDevice ? [lastDevice] : [])]);
  }

  /**
   * Who hears about something happening in a channel.
   *
   * A private conversation's explicit members; for a server channel, the
   * connected members who can view it. Membership of the server alone is not
   * enough, or a private channel's messages would reach everyone.
   */
  private static async getChannelRecipients(channel: any): Promise<number[]> {
    if (!channel.serverId) {
      const channelMembers = await ChannelMember.findAll({ where: { channelId: channel.id }, attributes: ["userId"] });
      return channelMembers.map((member) => member.userId);
    }

    const serverMembers = await ServerMember.findAll({ where: { serverId: channel.serverId }, attributes: ["userId"] });
    const connected = await SocketService.getConnectedUserIds(serverMembers.map((member) => member.userId));
    if (connected.length === 0) return [];
    return PermissionService.filterUsersWhoCanView(channel, connected);
  }

  static async emitToUser(userId: number, event: string, data: any): Promise<void> {
    const io = SocketService.getIO();

    await this.emitWithStatusPrivacy([userId], event, data);
    // Revocation must still reach a bot whose credential just stopped working.
    // Never forward account/private events into the bot audience.
    if (event === SocketEventType.VOICE_DISCONNECTED || event === SocketEventType.VOICE_ACCESS_REVOKED)
      io.to(this.botRoom(userId)).emit(event, data);

    // someone from elsewhere in one of our calls has no sockets here: their own instance tells them
    const events = federationEvents();
    if (events.CALL_USER_EVENTS[event]) {
      const user = await User.findByPk(userId, { attributes: ["id", "guid", "instanceId"] });
      if (user?.instanceId) await events.callUser(user, event, data);
    }
  }

  /** one emit to several users' sockets, for events that carry no user status and stay on this instance */
  static emitToUsers(userIds: number[], event: string, data: any) {
    if (userIds.length) SocketService.getIO().to(userIds.map(this.userRoom)).emit(event, data);
  }

  static async emitToFriends(userId: number, event: string, data: any): Promise<void> {
    const io = SocketService.getIO();

    // lookup all accepted friendships for the user
    const friendships = await Friendship.findAll({
      where: {
        [Op.or]: [{ initiatorId: userId }, { recipientId: userId }],
        status: FriendshipStatus.ACCEPTED,
      },
    });

    // collect all friend user ids
    const friendIds = new Set<number>();
    friendships.forEach((friendship) => {
      if (friendship.initiatorId === userId) {
        friendIds.add(friendship.recipientId);
      } else {
        friendIds.add(friendship.initiatorId);
      }
    });

    // emit to all connected sockets of each friend
    await this.emitWithStatusPrivacy([...friendIds], event, data);
  }

  static async emitToChannel(channelId: number, event: string, data: any): Promise<void> {
    const io = SocketService.getIO();

    // lookup the channel to determine type
    const channel = await Channel.findOne({
      where: { id: channelId },
    });

    if (!channel) return;

    const userIds = new Set<number>(await SocketService.getChannelRecipients(channel));

    // emit to all connected sockets of each user
    await this.emitWithStatusPrivacy([...userIds], event, data);

    await this.emitChannelEventToBots(channel, [...userIds], event, data);

    // and to the instances of anyone elsewhere who can see it
    await federationEvents().channelEvent(channel, event, data);
  }

  /**
   * emit to every member of a channel except one user.
   *
   * used for call signalling, where the caller must not receive their own ring.
   */
  static async emitToChannelExcept(channelId: number, exceptUserId: number, event: string, data: any): Promise<void> {
    const io = SocketService.getIO();

    const channel = await Channel.findOne({ where: { id: channelId } });
    if (!channel) return;

    const userIds = new Set<number>(await SocketService.getChannelRecipients(channel));

    userIds.delete(exceptUserId);

    await this.emitWithStatusPrivacy([...userIds], event, data);
    await this.emitChannelEventToBots(channel, [...userIds], event, data);
  }

  private static async emitChannelEventToBots(channel: any, userIds: number[], event: string, data: any) {
    if (
      !channel.serverId ||
      channel.instanceId ||
      !(
        (channel.type === "SERVER_TEXT" && BOT_CHANNEL_EVENTS.has(event)) ||
        (channel.type === "SERVER_VOICE" && BOT_VOICE_EVENTS.has(event))
      ) ||
      !userIds.length
    )
      return;
    const bots = await database.ServerBot.findAll({
      where: { userId: userIds, serverId: channel.serverId, enabled: true, deletedAt: null },
    });
    for (const bot of bots) {
      if (!(await BotAccessService.active(bot.userId, bot.serverId))) continue;
      const mask = await PermissionService.getUserChannelPermissions(channel.id, bot.userId, true);
      if (!hasChannelPermission(mask, "view_channel")) continue;
      if (channel.type === "SERVER_VOICE" && !hasChannelPermission(mask, "connect")) continue;
      // Only the currently persisted token's sessions receive data. A revoked socket cannot
      // receive during the interval before its disconnect arrives, including across workers.
      const tokens = await database.UserToken.findAll({
        where: { userId: bot.userId, tokenType: "BOT", expiresAt: { [Op.gt]: new Date() } },
        attributes: ["guid"],
      });
      if (tokens.length) {
        const UserPeerSettingService = require("./userPeerSetting")
          .default as typeof import("./userPeerSetting").default;
        const payload = carriesUserStatus(data)
          ? applyStatusMasks(data, await UserPeerSettingService.getMasksForViewer(bot.userId))
          : data;
        this.getIO()
          .to(tokens.map((token) => this.sessionRoom(token.guid)))
          .emit(event, payload);
      }
    }
  }

  static async emitToServer(serverId: number, event: string, data: any): Promise<void> {
    const io = SocketService.getIO();

    if (carriesUserStatus(data)) {
      // each member may mask someone's status differently, so these go one by one
      const serverMembers = await ServerMember.findAll({ where: { serverId }, attributes: ["userId"] });
      await this.emitWithStatusPrivacy([...new Set<number>(serverMembers.map((member) => member.userId))], event, data);
    } else {
      // the room holds every member's connections (joinServerRooms, syncServerRoom)
      io.to(this.serverRoom(serverId)).emit(event, data);
    }

    // instances with members here hold a copy of the server, which this may change
    const events = federationEvents();
    if (events.SERVER_SNAPSHOT_EVENTS.has(event)) await events.serverChanged(serverId, event, data);
    // its events are kept here alone; members elsewhere are told to ask for them again
    if (event === SocketEventType.CALENDAR_UPDATED) await events.calendarChanged(serverId, data);
  }

  /**
   * Public profile changes reach shared members; cross-instance presence reaches accepted friends only.
   * `masks` stands in for the user's own peer settings: someone from elsewhere has none here,
   * and their home instance says whom they mask their status from.
   */
  static async emitToLiveStatusSubscribers(
    userId: number,
    event: string,
    data: any,
    masks?: Map<number, string>,
  ): Promise<void> {
    const io = SocketService.getIO();

    // dynamically import to avoid circular dependency
    const UserService = require("./user").default;
    const UserPeerSettingService = require("./userPeerSetting").default;

    // get all users who should receive this status event
    const targetUserIds = await UserService.getUsersForLiveStatusEvent(userId, event === SocketEventType.USER_STATUS);

    // Anyone this user has masked their status from gets a different payload,
    // so the broadcast cannot be one object sent to everyone.
    //
    // Each payload also passes the current viewer's friendship and block masks below.
    let maskedStatusByViewer = new Map<number, string>();
    try {
      if (masks) maskedStatusByViewer = masks;
      else {
        const settings = await UserPeerSettingService.listForUser(userId);
        settings.forEach((setting: any) => {
          if (setting.maskedStatus) maskedStatusByViewer.set(setting.peerId, setting.maskedStatus);
        });
      }
    } catch (error) {
      appLogger.error("failed to load status masks for broadcast", error);
      return;
    }

    // emit to all connected sockets of each target user
    for (const targetUserId of targetUserIds) {
      const maskedStatus = maskedStatusByViewer.get(targetUserId);
      const payload = maskedStatus
        ? { ...data, activeStatus: maskedStatus, mobilePlatform: null, statusMessage: null, statusEmoji: null }
        : data;

      await this.emitWithStatusPrivacy([targetUserId], event, payload);
    }

    // Only instances with accepted friends hear local presence; remote users' homes own their updates.
    if (event === SocketEventType.USER_STATUS && !masks) await federationEvents().presenceChanged(userId);
  }
}
