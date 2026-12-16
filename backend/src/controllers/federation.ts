import { Request, Response, NextFunction } from "express";
import { col, fn, where as sqlWhere } from "sequelize";

import { Op, UniqueConstraintError } from "sequelize";
import {
  FEDERATION_HEADERS,
  FEDERATION_PROTOCOL_VERSION,
  IFederationInvitePreview,
  IFederationServerLiveResponse,
  IRefractWellKnown,
  MESSAGE_PAGE_SIZE,
  USER_INSTANCE_ROLES,
  hasChannelPermission,
  isGuidOfType,
  parseGuid,
} from "@refract-chat/sdk";

import database from "../../models";
import ConfigLibrary from "../lib/config";
const { User, Server, Channel, Message, Media } = database;
import storage from "../redis/redis";

import MessageController from "./message";
import LivekitController from "./livekit";
import VoiceAfkService from "../services/voiceAfk";
import VoiceStateService from "../services/voiceState";
import TokenService from "../services/token";
import { announceMemberJoined } from "./server";
import InviteLinkService, { InviteLinkError } from "../services/inviteLink";
import ServerMemberService from "../services/serverMember";
import ServerInviteService from "../services/serverInvite";
import PermissionService from "../services/permission";
import AuditLogService from "../services/auditLog";
import SocketService from "../services/socket";
import UserService from "../services/user";
import UserDiscoveryService from "../services/userDiscovery";
import ChannelService from "../services/channel";
import ChannelMemberService from "../services/channelMember";
import FriendshipService from "../services/friendship";
import FederationAudience from "../federation/audience";
import FederationActivities from "../federation/activities";
import FederationChannels from "../federation/channels";
import ActivityService, { ACTIVITY_END_REFUSAL } from "../services/activity";
import FederationManage from "../federation/manage";
import FederationMedia from "../federation/media";
import FederationMessages from "../federation/messages";
import FederationReactions from "../federation/reactions";
import FederationServers from "../federation/servers";
import FederationSoundboard from "../federation/soundboard";
import FederationShadows from "../federation/shadows";
import { ChannelType, FriendshipStatus, MAX_GROUP_CONVERSATION_MEMBERS, SocketEventType } from "@refract-chat/sdk";

import { LIVEKIT_PUBLIC_URL } from "../lib/const";
import { sendError } from "../lib/responseHelper";
import { accountAccessError } from "../services/session";
import MediaService from "../services/media";
import FederationKeys from "../federation/keys";
import FederationPolicy from "../federation/policy";
import FederationCall from "../federation/call";
import Inbox from "../federation/inbox";
import { describeUser, describeUsers } from "../federation/shadows";
import { describePresence } from "../federation/presenceSource";

/** Accounts other instances may see: approved ones, not those pending or denied. */
const VISIBLE_ROLES = USER_INSTANCE_ROLES.filter((role) => role !== "NEW" && role !== "DENIED");

/**
 * The local copy of the user a request acts for; refuses the request if it
 * names none, or someone this instance has denied.
 */
function actor(request: Request, response: Response): any | null {
  const user = request.federation?.actorUser;
  if (!user) {
    sendError(response, "user_not_found", "This request must be made for one of the sender's users.", 403);
    return null;
  }
  const denied = accountAccessError(user, [], false, { allowRemote: true });
  if (denied) {
    sendError(response, denied, undefined, 403);
    return null;
  }
  return user;
}

/** One of our own channels, by GUID; copies of other instances' channels are never served from here. */
const ownChannel = (guid: string) => Channel.findOne({ where: { guid, instanceId: null } });

/** The actor's permissions in one of our channels, if they can see it at all. */
async function channelAccess(channel: any, userId: number): Promise<bigint | null> {
  const permissions = await PermissionService.getUserChannelPermissions(channel.id, userId);
  return permissions !== 0n && hasChannelPermission(permissions, "view_channel") ? permissions : null;
}

/**
 * The server-to-server API. Everything but the well-known file runs behind
 * federationAuth, so `request.federation` names the verified sender.
 *
 * These are plain JSON replies rather than the client API's envelope helpers:
 * no status masking applies between instances.
 */
export default class FederationController {
  static presence = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const viewer = actor(request, response);
      if (!viewer) return;
      const user = await User.findOne({ where: { guid: String(request.params.guid), instanceId: null } });
      if (!user || !(await UserService.canViewUserStatus(viewer.id, user.id))) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }
      const domain = request.federation!.instance.baseUrl;
      const snapshot = await describePresence(user.id, [domain], true);
      if (!snapshot?.presences.has(domain)) return sendError(response, "insufficient_permissions", undefined, 403);
      response.json({ success: true, updatedAt: snapshot.updatedAt, presence: snapshot.presences.get(domain) });
    } catch (error) {
      next(error);
    }
  };
  static getReactionEmoji = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const emoji = await FederationReactions.describeEmoji(String(request.params.guid));
      if (!emoji) return sendError(response, "not_found", undefined, 404);
      response.json({ emoji });
    } catch (error) {
      next(error);
    }
  };

  static changeReaction = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const message = await Message.findOne({ where: { guid: String(request.params.guid) } });
      const channel = message ? await Channel.findOne({ where: { id: message.channelId, instanceId: null } }) : null;
      if (!message || !channel) return sendError(response, "message_not_found", undefined, 404);
      await FederationReactions.change(message, user, request.body);
      response.json({
        messageGuid: message.guid,
        channelGuid: channel.guid,
        reactions: await FederationReactions.snapshot(message),
      });
    } catch (error) {
      next(error);
    }
  };

  static issueDirectedInvite = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const server = await Server.findOne({ where: { guid: String(request.params.guid), instanceId: null } });
      if (!server) return sendError(response, "server_not_found", undefined, 404);
      const invitee = await FederationShadows.resolveUser(request.federation!.instance, request.body.inviteeGuid);
      if (!invitee) return sendError(response, "user_not_found", undefined, 404);
      const issued = await ServerInviteService.issue(server.id, user.id, invitee.id, request.body.requestId);
      if ("problem" in issued)
        return sendError(response, issued.problem.code, issued.problem.message, issued.problem.status);
      response.json({ invite: issued.wire });
    } catch (error) {
      next(error);
    }
  };

  static readDirectedInvite = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const invite = await ServerInviteService.readOwn(String(request.params.guid), user.id);
      if (!invite) return sendError(response, "invite_not_found", undefined, 404);
      response.json({ invite: await ServerInviteService.toWire(invite) });
    } catch (error) {
      next(error);
    }
  };

  static answerDirectedInvite = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const invite = await ServerInviteService.readOwn(String(request.params.guid), user.id);
      if (!invite || invite.inviteeId !== user.id) return sendError(response, "invite_not_found", undefined, 404);
      const accepted = request.params.action === "accept";
      const result = accepted
        ? await ServerInviteService.accept(invite.id, user.id)
        : await ServerInviteService.decline(invite.id, user.id);
      for (const card of result.resolved ?? [])
        await SocketService.emitToChannel(card.channelId, SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED, card);
      if ("problem" in result)
        return sendError(response, result.problem.code, result.problem.message, result.problem.status);
      if (accepted && result.joined) {
        const member = await ServerMemberService.checkMembership(result.serverId, user.id);
        await announceMemberJoined(result.serverId, member, UserService.transformToStandard(user));
      }
      await invite.reload();
      const described = accepted
        ? await FederationServers.describeFor(invite.serverId, request.federation!.instance.baseUrl)
        : null;
      if (accepted && !described) return sendError(response, "server_not_found", undefined, 404);
      response.json({ invite: await ServerInviteService.toWire(invite), ...(described ?? {}) });
    } catch (error) {
      next(error);
    }
  };

  static cancelDirectedInvite = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const invite = await ServerInviteService.readOwn(String(request.params.guid), user.id);
      if (!invite || invite.inviterId !== user.id) return sendError(response, "invite_not_found", undefined, 404);
      const result = await ServerInviteService.cancel(invite.id, user.id);
      if ("problem" in result)
        return sendError(response, result.problem.code, result.problem.message, result.problem.status);
      for (const card of result.resolved)
        await SocketService.emitToChannel(card.channelId, SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED, card);
      response.json({ invite: await ServerInviteService.toWire(result.invite) });
    } catch (error) {
      next(error);
    }
  };
  /** `/.well-known/refract.json`: who we are, where to reach us, and the key we sign with. */
  static wellKnown = async (request: Request, response: Response, next: NextFunction) => {
    try {
      if (!FederationPolicy.isEnabled()) return sendError(response, "federation_disabled", undefined, 404);
      const domain = FederationPolicy.localDomain();
      const body: IRefractWellKnown = {
        version: FEDERATION_PROTOCOL_VERSION,
        base_url: domain,
        federation_url: `${FederationPolicy.scheme()}://${domain}/federation/v1`,
        livekit_url: LIVEKIT_PUBLIC_URL ?? null,
        public_key: FederationKeys.publicKey(),
      };
      response.set("Cache-Control", "public, max-age=300");
      response.json(body);
    } catch (error) {
      next(error);
    }
  };

  /** Another instance asks whether we are here. Getting this far, verified, is the answer. */
  static ping = (_request: Request, response: Response) => {
    response.json({ success: true });
  };

  /** Events from another instance: checked, de-duplicated and queued, or held while it waits for an admin. */
  static inbox = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const { instance, trusted } = request.federation!;
      const result = trusted
        ? await Inbox.receive(instance.baseUrl, request.body.activities, {
            sentAt: Date.parse(request.get(FEDERATION_HEADERS.date) ?? ""),
          })
        : await Inbox.hold(instance.baseUrl, request.body.activities);
      response.status(202).json({ success: true, ...result });
    } catch (error) {
      next(error);
    }
  };

  /** One of our users, by exact username (ignoring case) or by GUID. */
  static getUser = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const key = String(request.params.user ?? "");
      let user: any = null;
      if (isGuidOfType(key, "user")) {
        if (FederationPolicy.isLocal(parseGuid(key)!.instance)) {
          user = await User.findOne({ where: { guid: key, instanceId: null, instanceRole: VISIBLE_ROLES } });
        }
      } else if (key.length <= 32) {
        user = await User.findOne({
          where: [
            sqlWhere(fn("lower", col("username")), key.toLowerCase()),
            { instanceId: null, instanceRole: VISIBLE_ROLES },
          ],
        });
      }
      if (!user) return sendError(response, "user_not_found", undefined, 404);
      const actorId = request.federation?.actorUser?.id;
      const domain = request.federation!.instance.baseUrl;
      // Finding someone (by username, or marked as a search, which friend requests are) follows
      // their search setting. A GUID names someone the asking instance says it already knows of,
      // to join a server, take a message or refresh a profile: that is checked, not taken on its
      // word. It must hold a copy of them, or have just been sent a request signed as them.
      const searching = !isGuidOfType(key, "user") || request.query.search === "1";
      const visible =
        (await UserDiscoveryService.canDiscover(actorId, user)) ||
        (!searching &&
          ((await FederationAudience.liveKnowingUser(user.id)).includes(domain) ||
            (await storage.federation.wasIntroduced(domain, user.guid))));
      if (!visible) return sendError(response, "user_not_found", undefined, 404);
      // before a conversation or a message to them: the same check as for someone here
      if (request.query.message === "1") {
        const refusal = actorId ? await UserService.messagingRefusal(actorId, user.id) : "messaging_not_allowed";
        if (refusal) return sendError(response, refusal, undefined, 403);
      }
      response.json({ success: true, user: await describeUser(user, { includeProfile: true }) });
    } catch (error) {
      next(error);
    }
  };

  // ==================== Media ====================

  /**
   * One of our files, for an instance whose people are opening it. Only what is
   * linked to something, and an attachment only if that instance has someone
   * who can see where it was posted: knowing a GUID is not taken as proof.
   */
  static media = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const media = await FederationMedia.ownForFetch(
        String(request.params.guid),
        request.federation!.instance.baseUrl,
        request.params.mediaType ? String(request.params.mediaType) : undefined,
      );
      if (!media) return sendError(response, "not_found", undefined, 404);
      if (request.params.mediaType === "custom_emoji" && request.query.metadata === "true") {
        return response.json({ success: true, media: FederationMedia.toRef(media) });
      }
      const { stream, size } = await MediaService.openStream(media);
      response.setHeader("Content-Type", "application/octet-stream");
      response.setHeader("Cache-Control", "no-store");
      if (size !== undefined) response.setHeader("Content-Length", size);
      stream.on("error", () =>
        response.headersSent ? response.destroy() : sendError(response, "not_found", undefined, 404),
      );
      response.on("close", () => stream.destroy());
      stream.pipe(response);
    } catch (error: any) {
      if (error?.code === "ENOENT" || error?.name === "NoSuchKey")
        return sendError(response, "not_found", undefined, 404);
      next(error);
    }
  };

  // ==================== Servers ====================

  /** What an invite to one of our servers leads to. */
  static previewInvite = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const preview = await InviteLinkService.preview(
        String(request.params.code),
        request.federation!.actorUser?.id ?? 0,
      );
      const server = await Server.findByPk(preview.server.id, { attributes: ["guid", "icon", "banner"] });
      // Its pictures go by reference, as a member's copy of the server gets
      // them: the asking instance fetches the bytes from here when someone
      // there opens the invite. Only what `media` above would serve.
      const pictureIds = [server.icon, server.banner].filter(Boolean);
      const pictures = new Map<number, any>(
        pictureIds.length
          ? (await Media.findAll({ where: { id: pictureIds, instanceId: null, status: "linked" } })).map(
              (media: any) => [media.id, media],
            )
          : [],
      );
      const picture = (id: number | null) => (id && pictures.has(id) ? FederationMedia.toRef(pictures.get(id)) : null);
      const inviter = preview.inviter ? await User.findByPk(preview.inviter.id) : null;
      const invite: IFederationInvitePreview = {
        code: preview.code,
        server: {
          guid: server.guid,
          name: preview.server.name,
          description: preview.server.description,
          icon: picture(server.icon),
          banner: picture(server.banner),
          memberCount: preview.server.memberCount,
        },
        inviter: inviter ? await describeUser(inviter) : null,
        expiresAt: preview.expiresAt,
        isMember: preview.isMember,
      };
      response.json({ success: true, invite });
    } catch (error) {
      if (error instanceof InviteLinkError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  /** Someone from another instance joins one of our servers with an invite. */
  static joinInvite = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const code = String(request.params.code);
      const joined = await InviteLinkService.join(code, user.id);
      if (!joined.alreadyMember) {
        const member = await ServerMemberService.checkMembership(joined.serverId, user.id);
        await announceMemberJoined(joined.serverId, member, UserService.transformToStandard(user));
        await AuditLogService.record(
          joined.serverId,
          user.id,
          "member_join_link",
          { type: "user", id: user.id, name: user.username },
          { code },
        );
      }
      const described = await FederationServers.describeFor(joined.serverId, request.federation!.instance.baseUrl);
      if (!described) return sendError(response, "server_not_found", undefined, 404);
      response.json({ success: true, alreadyMember: joined.alreadyMember, ...described });
    } catch (error) {
      if (error instanceof InviteLinkError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  /** One of our servers as a member's instance should hold it, to catch up after missed changes. */
  static getServer = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const server = await Server.findOne({ where: { guid: String(request.params.guid), instanceId: null } });
      if (!server || !(await ServerMemberService.checkMembership(server.id, user.id))) {
        return sendError(response, "server_not_found", undefined, 404);
      }
      const described = await FederationServers.describeFor(server.id, request.federation!.instance.baseUrl);
      if (!described) return sendError(response, "server_not_found", undefined, 404);
      response.json({ success: true, ...described });
    } catch (error) {
      next(error);
    }
  };

  /** A member from another instance can choose and play this server's own sounds. */
  static getServerSoundboard = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const server = await Server.findOne({ where: { guid: String(request.params.guid), instanceId: null } });
      if (!server || !(await ServerMemberService.checkMembership(server.id, user.id)))
        return sendError(response, "server_not_found", undefined, 404);
      response.json(await FederationSoundboard.describe(server));
    } catch (error) {
      next(error);
    }
  };

  /** Current voice rosters for the channels the signed actor, a member, may view. */
  static getServerLive = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const server = await Server.findOne({ where: { guid: String(request.params.guid), instanceId: null } });
      if (!server || !(await ServerMemberService.checkMembership(server.id, user.id)))
        return sendError(response, "server_not_found", undefined, 404);
      // their channels alone: someone else on their instance seeing more is no reason to tell them
      const viewable = await PermissionService.getViewableChannelIds(server.id, [user.id]);
      const channelIds = [...(viewable.get(user.id) ?? [])];
      const channels = await Channel.findAll({
        where: { id: channelIds, serverId: server.id, instanceId: null, type: ChannelType.SERVER_VOICE },
        attributes: ["id", "guid"],
      });
      // An empty channel needs a version too, so a missed leave clears the copy.
      // Capture it before reading Redis; a later live event must still win.
      const readAt = Date.now();
      const participantIds = new Set<number>();
      const result: IFederationServerLiveResponse = {
        channels: await Promise.all(
          channels.map(async (channel: any) => {
            const live = await storage.channelLive.getChannelLive(channel.id);
            for (const user of live?.users ?? []) participantIds.add(user.id);
            return {
              channelGuid: channel.guid,
              live: {
                version: live?.lastUpdated ?? readAt,
                users: (live?.users ?? []).map((user) => ({
                  userGuid: user.guid,
                  username: user.username,
                  isMuted: !!user.isMuted,
                  isDeaf: !!user.isDeaf,
                  isAfk: !!user.isAfk,
                  streams: user.streams ?? [],
                })),
              },
            };
          }),
        ),
        // The roster may arrive before the member snapshot on another queue.
        // Describe each participant once, without carrying full profile data.
        users: await describeUsers(await User.findAll({ where: { id: [...participantIds] } })),
      };
      response.json({ success: true, ...result });
    } catch (error) {
      next(error);
    }
  };

  /** Someone from another instance leaves one of our servers. */
  static leaveServer = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const server = await Server.findOne({ where: { guid: String(request.params.guid), instanceId: null } });
      if (!server) return sendError(response, "server_not_found", undefined, 404);
      if (server.createdBy === user.id) return sendError(response, "owner_cannot_leave");
      if (!(await ServerMemberService.removeMember(server.id, user.id))) {
        return sendError(response, "not_a_member", undefined, 404);
      }
      // the same events as anyone leaving; their instance hears through them too
      await SocketService.emitToServer(server.id, SocketEventType.SERVER_MEMBER_LEFT, {
        serverId: server.id,
        userId: user.id,
      });
      response.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  /**
   * A member from another instance changes one of our servers, or reads what
   * only we keep of it, as their roles here allow: the same route a client of
   * ours would call, with the same checks, run as our copy of them.
   */
  static manageServer = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const server = await Server.findOne({ where: { guid: String(request.params.guid), instanceId: null } });
      if (!server || !(await ServerMemberService.checkMembership(server.id, user.id))) {
        return sendError(response, "server_not_found", undefined, 404);
      }
      response.json(await FederationManage.perform(request.federation!.instance, server, user, request.body));
    } catch (error) {
      next(error);
    }
  };

  // ==================== Conversations ====================

  /** One of our conversations the actor is in, by GUID. */
  private static async ownConversation(request: Request, response: Response) {
    const user = actor(request, response);
    if (!user) return null;
    const channel = await Channel.findOne({
      where: { guid: String(request.params.guid), instanceId: null, serverId: null, type: ChannelType.PRIVATE },
    });
    if (!channel || !(await ChannelMemberService.checkMembership(channel.id, user.id))) {
      sendError(response, "channel_not_found", undefined, 404);
      return null;
    }
    return { user, channel };
  }

  /** A conversation as one of its members' instances should hold it. */
  static getConversation = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const found = await FederationController.ownConversation(request, response);
      if (!found) return;
      response.json({ success: true, ...(await FederationChannels.describe(found.channel.id)) });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Someone from another instance brings people into one of our conversations.
   * Their friendships with people elsewhere are their instance's to know, so it
   * vouches for those; anyone of ours must be their friend here, as for a local
   * user, so this is never a way to message strangers.
   */
  static addConversationMembers = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const found = await FederationController.ownConversation(request, response);
      if (!found) return;
      const guids: string[] = request.body.userGuids;

      const memberIds = new Set(await ChannelMemberService.getUserIdsByChannelId(found.channel.id));
      const newcomers: number[] = [];
      for (const guid of new Set<string>(guids)) {
        const user = await FederationShadows.resolveUser(request.federation!.instance, guid);
        if (!user) return sendError(response, "user_not_found", undefined, 404);
        if (memberIds.has(user.id)) continue;
        if (!user.instanceId) {
          const friendship = await FriendshipService.getFriendshipStatus(found.user.id, user.id);
          if (friendship.status !== FriendshipStatus.ACCEPTED) {
            return sendError(response, "insufficient_permissions", "You are not friends with everyone you chose", 403);
          }
        }
        newcomers.push(user.id);
      }
      if (memberIds.size + newcomers.length > MAX_GROUP_CONVERSATION_MEMBERS) {
        return sendError(response, "group_too_large");
      }
      for (const userId of newcomers)
        await ChannelMemberService.addMember(found.channel.id, userId, "MEMBER", found.user.id);
      if (newcomers.length) {
        const updated = await ChannelService.getPrivateChannel(found.channel.id);
        await SocketService.emitToChannel(found.channel.id, SocketEventType.CHANNEL_PRIVATE_CREATED, {
          channel: updated,
        });
      }
      response.json({ success: true, ...(await FederationChannels.describe(found.channel.id)) });
    } catch (error) {
      next(error);
    }
  };

  /** Someone from another instance leaves one of our conversations. */
  static leaveConversation = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const found = await FederationController.ownConversation(request, response);
      if (!found) return;
      const channelId = found.channel.id;
      const { deleteIfLast = false } = request.body ?? {};
      if (typeof deleteIfLast !== "boolean") return sendError(response, "invalid_parameters");
      await ChannelService.removePrivateMember(channelId, found.user.id, found.user.id, deleteIfLast);
      await SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MEMBER_LEFT, {
        channelId,
        userId: found.user.id,
      });
      response.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  // ==================== Messages ====================

  /**
   * A page of one of our channels, for a member's instance: the latest, or
   * those before/after a time (`before`/`after`, ISO), newest first.
   */
  static listMessages = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const channel = await ownChannel(String(request.params.guid));
      if (!channel || !(await channelAccess(channel, user.id))) {
        return sendError(response, "channel_not_found", undefined, 404);
      }
      const limit = Math.min(Math.max(Number(request.query.limit) || MESSAGE_PAGE_SIZE, 1), MESSAGE_PAGE_SIZE);
      const before = typeof request.query.before === "string" ? new Date(request.query.before) : null;
      const after = typeof request.query.after === "string" ? new Date(request.query.after) : null;
      if ((before && !Number.isFinite(before.getTime())) || (after && !Number.isFinite(after.getTime()))) {
        return sendError(response, "invalid_parameters", "before and after must be times");
      }
      const rows = await Message.findAll({
        where: {
          channelId: channel.id,
          ...(before || after
            ? { createdAt: { ...(before ? { [Op.lt]: before } : {}), ...(after ? { [Op.gt]: after } : {}) } }
            : {}),
        },
        order: [
          ["createdAt", "DESC"],
          ["id", "DESC"],
        ],
        limit,
      });
      const authors = await User.findAll({ where: { id: [...new Set(rows.map((row: any) => row.createdBy))] } });
      response.json({
        success: true,
        messages: await FederationMessages.toWire(rows),
        users: await describeUsers(authors),
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Someone from another instance writes in one of our channels, under the
   * same rules as anyone here. Their instance named the message: sending it
   * again under that name answers with the one already stored.
   */
  static sendMessage = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const channel = await ownChannel(String(request.params.guid));
      const permissions = channel ? await channelAccess(channel, user.id) : null;
      if (!channel || permissions === null) return sendError(response, "channel_not_found", undefined, 404);
      const { guid, content, replyToGuid, urgent, attachments, inviteGuid } = request.body;
      const stored = async () => {
        const existing = await Message.findOne({ where: { guid } });
        if (!existing) return null;
        if (existing.channelId !== channel.id || existing.createdBy !== user.id) return "conflict" as const;
        const [message] = await FederationMessages.toWire([existing]);
        return message;
      };
      const already = await stored();
      if (already === "conflict") return sendError(response, "guid_conflict", undefined, 409);
      if (already) return response.json({ success: true, message: already });
      if (!hasChannelPermission(permissions, "send_messages")) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }
      const invitation = inviteGuid
        ? await ServerInviteService.forMessage(request.federation!.instance, channel, user.id, inviteGuid)
        : undefined;
      if (invitation && invitation.wire.status !== "pending")
        return sendError(response, "invite_not_found", undefined, 404);
      if (invitation?.invite.messageId) return sendError(response, "invite_already_sent", undefined, 409);
      const reply = replyToGuid
        ? await Message.findOne({ where: { guid: replyToGuid, channelId: channel.id }, attributes: ["id"] })
        : null;
      if (replyToGuid && !reply) return sendError(response, "message_not_found", "cannot reply to that message", 404);
      // files its writer's instance holds, which we fetch from it when someone here opens them
      const files = await Promise.all((attachments ?? []).map((ref: any) => FederationMedia.upsertRef(ref)));
      if (files.some((file) => !file)) return sendError(response, "invalid_parameters", "invalid attachments");
      let result;
      try {
        result = await MessageController.send(
          user.id,
          permissions,
          channel.id,
          {
            content: await FederationMessages.contentFromWire(content, request.federation!.instance.baseUrl),
            replyToMessageId: reply?.id ?? null,
            urgent,
          },
          { guid, remoteMediaIds: files.map((file) => file.id), invitation },
        );
      } catch (error) {
        // the same message twice at once: the other try stored it
        if (!(error instanceof UniqueConstraintError)) throw error;
        const raced = await stored();
        if (!raced || raced === "conflict") return sendError(response, "guid_conflict", undefined, 409);
        return response.json({ success: true, message: raced });
      }
      if (!result.ok) return sendError(response, result.code, result.message, result.status);
      const [message] = await FederationMessages.toWire([await Message.findByPk(result.value.id)]);
      response.json({ success: true, message });
    } catch (error) {
      next(error);
    }
  };

  /** A message in one of our channels, for the edit and delete endpoints. */
  private static async ownMessage(request: Request, response: Response) {
    const user = actor(request, response);
    if (!user) return null;
    const message = await Message.findOne({ where: { guid: String(request.params.guid) } });
    const channel = message ? await Channel.findOne({ where: { id: message.channelId, instanceId: null } }) : null;
    const permissions = channel ? await channelAccess(channel, user.id) : null;
    if (!message || !channel || permissions === null) {
      sendError(response, "message_not_found", undefined, 404);
      return null;
    }
    return { user, message, channel, permissions };
  }

  static editMessage = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const found = await FederationController.ownMessage(request, response);
      if (!found) return;
      const result = await MessageController.edit(
        found.user.id,
        found.permissions,
        found.channel.id,
        found.message.id,
        await FederationMessages.contentFromWire(request.body.content, request.federation!.instance.baseUrl),
      );
      if (!result.ok) return sendError(response, result.code, result.message, result.status);
      const [message] = await FederationMessages.toWire([await Message.findByPk(found.message.id)]);
      response.json({ success: true, message });
    } catch (error) {
      next(error);
    }
  };

  static deleteMessage = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const found = await FederationController.ownMessage(request, response);
      if (!found) return;
      const result = await MessageController.remove(
        found.user.id,
        found.permissions,
        found.channel.id,
        found.message.id,
      );
      if (!result.ok) return sendError(response, result.code, result.message, result.status);
      response.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  // ==================== Activities ====================

  /** One of our server voice channels the actor can see, for what is open in its call. */
  private static async ownCall(request: Request, response: Response) {
    const user = actor(request, response);
    if (!user) return null;
    const channel = await ownChannel(String(request.params.guid));
    const permissions =
      channel?.serverId && channel.type === ChannelType.SERVER_VOICE ? await channelAccess(channel, user.id) : null;
    if (!channel || permissions === null || !(await ServerMemberService.checkMembership(channel.serverId, user.id))) {
      sendError(response, "channel_not_found", undefined, 404);
      return null;
    }
    return { user, channel, permissions };
  }

  /** What is open in a call of ours, and with `?catalog=1` what it could open: for a member's instance. */
  static getChannelActivity = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const found = await FederationController.ownCall(request, response);
      if (!found) return;
      response.json(await FederationActivities.answer(found.channel, request.query.catalog === "1"));
    } catch (error) {
      next(error);
    }
  };

  /**
   * Someone from another instance, in a call of ours, opens an activity in it,
   * joins or leaves the one that is open, or closes it for everyone: under
   * the rules for anyone here. Answers with what is open afterwards.
   */
  static changeChannelActivity = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const found = await FederationController.ownCall(request, response);
      if (!found) return;
      const { user, channel, permissions } = found;
      const { action, activityId } = request.body;
      if ((action === "start" || action === "join") && !hasChannelPermission(permissions, "connect")) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }
      if (action === "end") {
        const open = await ActivityService.getSession(channel.id);
        if (open && !(await ActivityService.canEnd(open, user.id))) {
          return sendError(response, "insufficient_permissions", ACTIVITY_END_REFUSAL, 403);
        }
        await ActivityService.end(channel.id);
      } else if (action === "leave") {
        await ActivityService.leave(channel.id, user.id);
      } else {
        const result =
          action === "start"
            ? await ActivityService.start(channel.id, user.id, activityId)
            : await ActivityService.join(channel.id, user.id);
        if ("code" in result && "status" in result) {
          return sendError(response, result.code, result.message, result.status);
        }
      }
      response.json(await FederationActivities.answer(channel));
    } catch (error) {
      next(error);
    }
  };

  /** What pages in a call's activity sent each other, between instances. */
  static activityMessages = async (request: Request, response: Response, next: NextFunction) => {
    try {
      await FederationActivities.receive(request.federation!.instance, request.body);
      response.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  // ==================== Calls ====================

  static voiceRoute = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const channel = await ownChannel(request.body.channelGuid);
      if (!channel || channel.serverId) return sendError(response, "channel_not_found", undefined, 404);
      await VoiceAfkService.assertAccess(channel, user.id);
      const route = await FederationCall.reserve(channel, user, request.body.host);
      if (await FederationCall.shouldRing(channel, user, route)) await LivekitController.announceCall(user, channel);
      response.json(route);
    } catch (error) {
      next(error);
    }
  };

  static voiceVerify = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const channel = await ownChannel(request.body.channelGuid);
      if (!channel || channel.serverId) return sendError(response, "channel_not_found", undefined, 404);
      response.json(
        await FederationCall.verify(
          channel,
          request.federation!.instance.baseUrl,
          request.body.userGuid,
          request.body.callId,
        ),
      );
    } catch (error) {
      next(error);
    }
  };

  static voiceEnforce = async (request: Request, response: Response, next: NextFunction) => {
    try {
      await FederationCall.enforce(
        request.body.channelGuid,
        request.federation!.instance.baseUrl,
        request.body.callId,
        request.body.action,
      );
      response.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  static voiceLive = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const channel = await ownChannel(request.body.channelGuid);
      if (!channel || channel.serverId) return sendError(response, "channel_not_found", undefined, 404);
      await FederationCall.receiveLive(
        channel,
        request.federation!.instance.baseUrl,
        request.body.callId,
        request.body.live,
        request.body.finished,
      );
      response.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  static voiceState = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const channel = await Channel.findOne({ where: { guid: String(request.body?.channelGuid ?? "") } });
      if (!channel) return sendError(response, "channel_not_found", undefined, 404);
      if (!FederationPolicy.isLocal(await FederationCall.host(channel)))
        return sendError(response, "insufficient_permissions", undefined, 403);
      response.json(await VoiceStateService.set(channel, user, request.body));
    } catch (error) {
      next(error);
    }
  };

  static voiceAfk = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const channel = await Channel.findOne({ where: { guid: String(request.body?.channelGuid ?? "") } });
      if (!channel) return sendError(response, "channel_not_found", undefined, 404);
      if (!FederationPolicy.isLocal(await FederationCall.host(channel)))
        return sendError(response, "insufficient_permissions", undefined, 403);
      response.json(await VoiceAfkService.set(channel, user, request.body?.isAfk));
    } catch (error) {
      next(error);
    }
  };

  /**
   * A LiveKit token for someone from another instance to join a call in one of
   * our channels, under the same checks as anyone here. They connect to our
   * LiveKit with it; their own instance only passes it on.
   */
  static voiceToken = async (request: Request, response: Response, next: NextFunction) => {
    try {
      const user = actor(request, response);
      if (!user) return;
      const channel = await Channel.findOne({ where: { guid: request.body.channelGuid } });
      const permissions = channel ? await channelAccess(channel, user.id) : null;
      const member = channel
        ? channel.serverId
          ? await ServerMemberService.checkMembership(channel.serverId, user.id)
          : await ChannelMemberService.checkMembership(channel.id, user.id)
        : null;
      if (!channel || permissions === null || !member) return sendError(response, "channel_not_found", undefined, 404);
      if (!hasChannelPermission(permissions, "connect")) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }
      let sharedKey: string | undefined;
      if (request.body.callId) {
        if (channel.serverId) return sendError(response, "insufficient_permissions", undefined, 403);
        sharedKey = (await FederationCall.authorizeHost(channel, user, request.body.callId)).encryptionKey;
      } else if (channel.instanceId || (await FederationCall.applies(channel))) {
        // Private federation calls require an owner-selected host and shared key.
        return sendError(response, "invalid_parameters", "Resolve the call host before requesting a token.", 400);
      }
      const parent = await TokenService.federatedVoiceParent(user.id);
      const issued = await LivekitController.issueToken(
        { id: user.id, guid: user.guid, username: user.username },
        channel,
        parent,
        request.body.client ?? "desktop",
        sharedKey,
        !sharedKey,
        request.body.entranceSoundId,
      );
      if (!issued.ok) return sendError(response, issued.code, issued.message, issued.status);
      response.json({ success: true, ...issued.value });
    } catch (error) {
      next(error);
    }
  };
}
