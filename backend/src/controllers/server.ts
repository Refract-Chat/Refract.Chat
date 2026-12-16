import { appLogger } from "../middleware/logging";

import {
  SocketEventType,
  ChannelType,
  normalizeInstanceDomain,
  getServerAfkTimeout,
  isServerAfkTimeout,
  getServerWelcomeChannelId,
} from "@refract-chat/sdk";

import SocketService from "../services/socket";
import PushService from "../services/push";
import ConfigLibrary from "../lib/config";

import ServerService from "../services/server";
import ServerMemberService from "../services/serverMember";
import MediaService from "../services/media";
import UserService from "../services/user";
import ServerInviteService, { InviteProblem, ResolvedInvite } from "../services/serverInvite";
import ServerDeletionService from "../services/serverDeletion";
import InviteLinkService, { InviteLinkError } from "../services/inviteLink";
import AuditLogService from "../services/auditLog";
import ChannelReadService from "../services/channelRead";
import ChannelService from "../services/channel";
import AccessAnnounceService from "../services/accessAnnounce";
import PermissionService from "../services/permission";
import ServerRoleService from "../services/serverRole";
import VoiceAfkService from "../services/voiceAfk";
import { MAX_NICKNAME_LENGTH, MAX_SERVER_NAME_LENGTH, MAX_SERVER_DESCRIPTION_LENGTH } from "@refract-chat/sdk";
import { MediaType } from "@refract-chat/sdk";

import { sendSuccess, sendError } from "../lib/responseHelper";
import { userIdsFromGuids } from "../middleware/userGuid";
import {
  IUserServersResponse,
  ICreateServerResponse,
  ISingleServerResponse,
  ILeaveServerResponse,
  ISearchServerMembersResponse,
  IInvitableServersResponse,
  ISendServerInviteResponse,
  IAcceptServerInviteResponse,
  IDeclineServerInviteResponse,
  IDeleteServerResponse,
  IApiResponse,
  ISetNicknameResponse,
  IServerInviteLinkResponse,
  IServerInviteLinksResponse,
  IInviteLinkPreviewResponse,
  IJoinInviteLinkResponse,
  IAuditLogResponse,
} from "@refract-chat/sdk";
import AutoBadgeService from "../services/autoBadge";
import FederationServers from "../federation/servers";
import FederationPolicy from "../federation/policy";
import FederationMaintenance from "../federation/maintenance";

/** may see and revoke everyone's invite links, not only their own */
const canManageInvites = async (request, serverId: number) =>
  request.user?.instanceRole === "ADMIN" ||
  PermissionService.checkUserHasServerPermission(serverId, request.user!.id, "manage_invites");

/** a user by id, or null when there is none; other failures still throw */
const findUserById = (userId: number) =>
  UserService.getUserById(userId).catch((error) => {
    if (error instanceof Error && error.message === "User not found") return null;
    throw error;
  });

const sendInviteProblem = (response, problem: InviteProblem) =>
  sendError(response, problem.code, problem.message, problem.status);

/**
 * Tell a server its new member has arrived, and the member which server they
 * are now in. `addedBy` is set when someone put them there without asking, so
 * their client can say who.
 */
/** A request's `instance`, when it names another instance rather than this one. */
const remoteInstanceParam = (value: unknown): string | null => {
  const domain = typeof value === "string" ? normalizeInstanceDomain(value) : null;
  return domain && !FederationPolicy.isLocal(domain) ? domain : null;
};

export const announceMemberJoined = async (
  serverId: number,
  member: any,
  user: any,
  addedBy?: { id: number; username: string },
) => {
  await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_JOINED, { serverId, member, user });

  const server = await ServerService.getOne(serverId);
  await SocketService.emitToUser(user.id, SocketEventType.SERVER_JOINED, addedBy ? { server, addedBy } : { server });
};

/** redraw invite cards whose invite was just answered or voided, for both people in the conversation */
const announceInviteChanges = (resolved: ResolvedInvite[]) =>
  Promise.all(
    resolved.map(({ channelId, messageId, invite }) =>
      SocketService.emitToChannel(channelId, SocketEventType.CHANNEL_MESSAGE_INVITE_UPDATED, {
        channelId,
        messageId,
        invite,
      }),
    ),
  );

/** Forwarded messages have already been announced by their conversation owner. */
const announceSentInvite = async (sent: { channel: any; message: any; announced?: boolean }) => {
  if (sent.announced) return;
  await SocketService.emitToChannel(sent.channel.id, SocketEventType.CHANNEL_PRIVATE_CREATED, {
    channel: sent.channel,
  });
  await SocketService.emitToChannel(sent.channel.id, SocketEventType.CHANNEL_MESSAGE_ADDED, {
    message: sent.message,
  });
  PushService.queueMessage(sent.message.id);
};

export default class ServerController {
  // get servers where the user is a member
  static listServers = async (request, response, next) => {
    try {
      const userId = request.user!.id;

      const servers = await ServerService.listByUser(userId);
      // copies of other instances' servers catch up in the background if it has been a while
      FederationMaintenance.refreshStale(
        "server",
        servers.filter((server) => server.instance).map((server) => server.id),
      );
      return sendSuccess<IUserServersResponse>(response, { servers });
    } catch (error) {
      next(error);
    }
  };

  // create a new server
  static createServer = async (request, response, next) => {
    appLogger.debug("Received request to create server with body", request.body);

    try {
      const userId = request.user!.id;
      const userInstanceRole = request.user!.instanceRole;

      // check if users can create servers (MOD/ADMIN always can)
      const serverConfig = ConfigLibrary.getServerConfig();
      if (serverConfig && !serverConfig.usersCanCreateServers) {
        if (userInstanceRole !== "MOD" && userInstanceRole !== "ADMIN") {
          return sendError(response, "insufficient_permissions", undefined, 403);
        }
      }

      const { name, description, color } = request.body;
      if (typeof name !== "string" || name.trim().length === 0) {
        return sendError(response, "name_required");
      }

      const server = await ServerService.create({
        name: name.trim(),
        description: description || null,
        color: color || null,
        createdBy: userId,
      });
      await SocketService.syncServerRoom(server.server.id, [userId]);
      AutoBadgeService.recordAction(userId, "server_create");

      return sendSuccess<ICreateServerResponse>(response, server);
    } catch (error) {
      next(error);
    }
  };

  // get server details
  static getServer = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);

      const server = await ServerService.getOne(serverId);
      if (!server) {
        return sendError(response, "server_not_found", undefined, 404);
      }

      return sendSuccess<ISingleServerResponse>(response, { server });
    } catch (error) {
      next(error);
    }
  };

  // update server details
  static updateServer = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      const existingServer = await ServerService.getOne(serverId);
      if (!existingServer) {
        return sendError(response, "server_not_found", undefined, 404);
      }

      const updates: Record<string, any> = {};
      const linkedMediaIds: number[] = [];
      const removedMediaIds: number[] = [];

      const { afkTimeoutSeconds, welcomeChannelId, calendarsEnabled } = request.body;
      if (afkTimeoutSeconds !== undefined || welcomeChannelId !== undefined || calendarsEnabled !== undefined) {
        let config: Record<string, unknown> = {};
        try {
          const stored = JSON.parse(existingServer.config ?? "{}");
          if (stored && typeof stored === "object" && !Array.isArray(stored)) config = stored;
        } catch {
          // Legacy invalid configuration has no usable keys to preserve.
        }
        if (calendarsEnabled !== undefined) {
          if (typeof calendarsEnabled !== "boolean") {
            return sendError(response, "invalid_parameters", "Calendars enabled must be true or false.");
          }
          config.calendarsEnabled = calendarsEnabled;
        }
        if (afkTimeoutSeconds !== undefined) {
          if (!isServerAfkTimeout(afkTimeoutSeconds)) {
            return sendError(response, "invalid_parameters", "Choose a supported AFK timeout.");
          }
          config.afkTimeoutSeconds = afkTimeoutSeconds;
        }
        if (welcomeChannelId !== undefined) {
          if (welcomeChannelId !== null) {
            if (!Number.isSafeInteger(welcomeChannelId) || welcomeChannelId <= 0) {
              return sendError(
                response,
                "invalid_parameters",
                "Choose a text channel for welcome messages or disable them.",
              );
            }
            const channel = await ChannelService.getById(welcomeChannelId);
            if (!channel || channel.serverId !== serverId || channel.type !== ChannelType.SERVER_TEXT) {
              return sendError(
                response,
                "invalid_parameters",
                "The welcome channel must be a text channel in this server.",
              );
            }
            if (
              request.user?.instanceRole !== "ADMIN" &&
              !(await PermissionService.checkUserHasAllChannelPermissions(
                welcomeChannelId,
                request.user!.id,
                "view_channel",
              ))
            ) {
              return sendError(
                response,
                "insufficient_permissions",
                "You cannot select a channel you cannot view.",
                403,
              );
            }
          }
          config.welcomeChannelId = welcomeChannelId;
        }
        updates.config = JSON.stringify(config);
      }

      const currentServer = await ServerService.getMediaRefs(serverId);
      if (!currentServer) {
        return sendError(response, "server_not_found", undefined, 404);
      }

      if (request.body.name !== undefined) {
        if (typeof request.body.name !== "string" || request.body.name.trim().length === 0) {
          return sendError(response, "name_required");
        }

        updates.name = request.body.name.trim();
        if (updates.name.length > MAX_SERVER_NAME_LENGTH) {
          return sendError(
            response,
            "invalid_parameters",
            `Server names can contain at most ${MAX_SERVER_NAME_LENGTH} characters.`,
          );
        }
      }

      if (request.body.description !== undefined) {
        updates.description =
          request.body.description === null || request.body.description === ""
            ? null
            : String(request.body.description).trim();
        if (updates.description && updates.description.length > MAX_SERVER_DESCRIPTION_LENGTH) {
          return sendError(
            response,
            "invalid_parameters",
            `Server descriptions can contain at most ${MAX_SERVER_DESCRIPTION_LENGTH} characters.`,
          );
        }
      }

      if (request.body.color !== undefined) {
        updates.color = request.body.color === null || request.body.color === "" ? null : String(request.body.color);
      }

      if (request.body.icon !== undefined) {
        const currentIconId = currentServer.icon as number | null;

        if (
          currentIconId &&
          (request.body.icon === null || Number.parseInt(String(request.body.icon), 10) !== currentIconId)
        ) {
          removedMediaIds.push(currentIconId);
        }

        if (request.body.icon === null) {
          updates.icon = null;
        } else {
          const iconId = Number.parseInt(String(request.body.icon), 10);
          if (Number.isNaN(iconId) || iconId <= 0) {
            return sendError(response, "invalid_parameters", "invalid icon media id");
          }

          if (iconId !== currentIconId) {
            const iconMedia = await MediaService.getOwnedMediaById(
              iconId,
              request.user!.id,
              MediaType.SERVER_ICON,
              "pending",
            );
            if (!iconMedia) {
              return sendError(response, "invalid_parameters", "invalid icon media");
            }

            updates.icon = iconMedia.id;
            linkedMediaIds.push(iconId);
          } else {
            updates.icon = currentIconId;
          }
        }
      }

      if (request.body.banner !== undefined) {
        const currentBannerId = currentServer.banner as number | null;

        if (
          currentBannerId &&
          (request.body.banner === null || Number.parseInt(String(request.body.banner), 10) !== currentBannerId)
        ) {
          removedMediaIds.push(currentBannerId);
        }

        if (request.body.banner === null) {
          updates.banner = null;
        } else {
          const bannerId = Number.parseInt(String(request.body.banner), 10);
          if (Number.isNaN(bannerId) || bannerId <= 0) {
            return sendError(response, "invalid_parameters", "invalid banner media id");
          }

          if (bannerId !== currentBannerId) {
            const bannerMedia = await MediaService.getOwnedMediaById(
              bannerId,
              request.user!.id,
              MediaType.SERVER_BANNER,
              "pending",
            );
            if (!bannerMedia) {
              return sendError(response, "invalid_parameters", "invalid banner media");
            }

            updates.banner = bannerMedia.id;
            linkedMediaIds.push(bannerId);
          } else {
            updates.banner = currentBannerId;
          }
        }
      }

      const updatedServerRecord = await ServerService.updateWithMedia(
        serverId,
        updates,
        linkedMediaIds,
        removedMediaIds,
      );

      if (!updatedServerRecord) {
        return sendError(response, "server_not_found", undefined, 404);
      }

      const server = await ServerService.getOne(serverId);
      if (!server) {
        return sendError(response, "server_not_found", undefined, 404);
      }

      // everyone hears the details; the member list stays with the one who asked
      await SocketService.emitToServer(serverId, SocketEventType.SERVER_UPDATED, {
        server: await ServerService.getOne(serverId, { members: false }),
      });

      if (request.body.afkTimeoutSeconds === 0) await VoiceAfkService.clearServer(serverId);

      const details: Record<string, unknown> = {};
      if (calendarsEnabled !== undefined) details.calendarsEnabled = calendarsEnabled;
      if (welcomeChannelId !== undefined && welcomeChannelId !== getServerWelcomeChannelId(existingServer.config)) {
        details.welcomeChannelId = { from: getServerWelcomeChannelId(existingServer.config), to: welcomeChannelId };
      }
      if (
        request.body.afkTimeoutSeconds !== undefined &&
        request.body.afkTimeoutSeconds !== getServerAfkTimeout(existingServer.config)
      ) {
        details.afkTimeoutSeconds = {
          from: getServerAfkTimeout(existingServer.config),
          to: request.body.afkTimeoutSeconds,
        };
      }
      if (updates.name !== undefined && updates.name !== existingServer.name) {
        details.name = { from: existingServer.name, to: updates.name };
      }
      if (updates.description !== undefined && updates.description !== existingServer.description) {
        details.description = true;
      }
      if (updates.color !== undefined && updates.color !== existingServer.color) details.color = updates.color;
      if (updates.icon !== undefined && updates.icon !== currentServer.icon) details.icon = true;
      if (updates.banner !== undefined && updates.banner !== currentServer.banner) details.banner = true;
      if (Object.keys(details).length > 0) {
        await AuditLogService.record(
          serverId,
          request.user!.id,
          "server_update",
          { type: "server", id: serverId, name: server.name },
          details,
        );
      }

      return sendSuccess<ISingleServerResponse>(response, { server });
    } catch (error) {
      next(error);
    }
  };

  // leave a server
  static leaveServer = async (request, response, next) => {
    try {
      const userId = request.user!.id;

      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      // check if user is the owner (can't leave if they own it)
      const server = await ServerService.getOne(serverId);
      if (!server) {
        return sendError(response, "server_not_found", undefined, 404);
      }

      if (server.createdBy === userId) {
        return sendError(response, "owner_cannot_leave");
      }

      // another instance's server: it takes us out, and our copy follows
      if (server.instance) {
        await FederationServers.leaveRemote(userId, await ServerService.getRow(serverId));
        return sendSuccess<ILeaveServerResponse>(response, {});
      }

      const removed = await ServerMemberService.removeMember(serverId, userId);
      if (!removed) {
        return sendError(response, "not_a_member", undefined, 404);
      }

      // emit member left event to remaining server members

      await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_LEFT, {
        serverId,
        userId,
      });

      await SocketService.emitToUser(userId, SocketEventType.SERVER_MEMBER_LEFT, {
        serverId,
        userId,
      });

      return sendSuccess<ILeaveServerResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  /**
   * Delete a server and everything in it. Only its owner may, or an instance
   * admin. The owner cannot leave a server, so this is also how they do.
   */
  static deleteServer = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      const owner = await ServerService.getOwnerId(serverId);
      if (owner === null) {
        return sendError(response, "server_not_found", undefined, 404);
      }
      // a copy of another instance's server goes when its owner deletes it there
      if ((await ServerService.getRow(serverId))?.instanceId) {
        return sendError(response, "remote_object_readonly", undefined, 409);
      }

      const instanceAdmin = request.user!.instanceRole === "ADMIN";
      if (owner !== userId && !instanceAdmin) {
        return sendError(response, "insufficient_permissions", "only the owner can delete a server", 403);
      }

      const deleted = await ServerDeletionService.deleteServer(serverId);
      if (!deleted) {
        return sendError(response, "server_not_found", undefined, 404);
      }

      await ServerDeletionService.announce(
        deleted,
        owner === userId ? { id: userId, username: request.user!.username } : null,
      );

      return sendSuccess<IDeleteServerResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  // remove a member from the server
  static kickMember = async (request, response, next) => {
    try {
      const actingUserId = request.user!.id;
      const serverId = parseInt(request.params.serverId);
      const targetUserId = parseInt(request.params.userId);

      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      if (isNaN(targetUserId)) {
        return sendError(response, "invalid_user_id");
      }

      if (actingUserId === targetUserId) {
        return sendError(response, "invalid_parameters");
      }

      const server = await ServerService.getOne(serverId);
      if (!server) {
        return sendError(response, "server_not_found", undefined, 404);
      }

      if (server.createdBy === targetUserId) {
        return sendError(response, "insufficient_permissions", undefined, 403);
      }

      const removed = await ServerMemberService.removeMember(serverId, targetUserId);
      if (!removed) {
        return sendError(response, "not_a_member", undefined, 404);
      }

      await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_LEFT, {
        serverId,
        userId: targetUserId,
      });

      await SocketService.emitToUser(targetUserId, SocketEventType.SERVER_MEMBER_LEFT, {
        serverId,
        userId: targetUserId,
      });

      await AuditLogService.record(serverId, actingUserId, "member_kick", {
        type: "user",
        id: targetUserId,
        name: await AuditLogService.userName(targetUserId),
      });

      return sendSuccess<ILeaveServerResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  /**
   * Hand the server to another member. Only its owner can. They keep the Admin
   * role, and can then leave without the server going with them.
   */
  static transferOwnership = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) return sendError(response, "invalid_server_id");
      const [newOwnerId] = (await userIdsFromGuids([request.body?.userGuid])) ?? [];
      if (newOwnerId === undefined) return sendError(response, "user_not_found", undefined, 404);

      const owner = await ServerService.getOwnerId(serverId);
      if (owner === null) return sendError(response, "server_not_found", undefined, 404);
      if (owner !== userId) {
        return sendError(response, "insufficient_permissions", "only the owner can hand the server on", 403);
      }
      if (newOwnerId === userId) return sendError(response, "invalid_parameters", "you already own it");
      if (!(await ServerMemberService.checkMembership(serverId, newOwnerId))) {
        return sendError(response, "member_not_found", "they are not in this server", 404);
      }
      // an owner acts through this instance, so it can't be someone who signs in elsewhere
      if ((await UserService.getUserById(newOwnerId)).instanceId) {
        return sendError(response, "invalid_parameters", "the server can't be handed to someone on another instance");
      }

      // the new owner can now see every channel; none of it should read as unread
      await ChannelReadService.applyAccessChange(serverId, [userId, newOwnerId], () =>
        ServerService.transferOwnership(serverId, newOwnerId),
      );

      const server = await ServerService.getOne(serverId, { members: false });
      await SocketService.emitToServer(serverId, SocketEventType.SERVER_UPDATED, { server });
      await ChannelService.emitServerChannelsUpdatedToUsers(serverId, [userId, newOwnerId]);
      // the owner's role moved too, which every member list shows
      await AccessAnnounceService.memberRolesChanged(serverId, [userId, newOwnerId]);
      await AccessAnnounceService.accessChanged(serverId, [userId, newOwnerId]);
      await AuditLogService.record(serverId, userId, "ownership_transfer", {
        type: "user",
        id: newOwnerId,
        name: await AuditLogService.userName(newOwnerId),
      });

      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      next(error);
    }
  };

  /**
   * Set a member's nickname in this server, or null to go back to their
   * username. Anyone may set their own. Someone else's needs
   * `manage_nicknames` and a role above theirs; the owner's, the owner.
   */
  static setNickname = async (request, response, next) => {
    try {
      const actorId = request.user!.id;
      const serverId = parseInt(request.params.serverId);
      const targetId = parseInt(request.params.userId);
      if (isNaN(serverId)) return sendError(response, "invalid_server_id");
      if (isNaN(targetId)) return sendError(response, "invalid_user_id");

      if (!request.body || !("nickname" in request.body)) {
        return sendError(response, "invalid_parameters", "send a nickname, or null to clear it");
      }
      const nickname = ServerMemberService.cleanNickname(request.body.nickname);
      if (nickname === undefined) {
        return sendError(response, "invalid_parameters", `a nickname is up to ${MAX_NICKNAME_LENGTH} characters`);
      }

      if (!(await ServerMemberService.checkMembership(serverId, targetId))) {
        return sendError(response, "member_not_found", undefined, 404);
      }

      if (targetId !== actorId) {
        const instanceAdmin = request.user?.instanceRole === "ADMIN";
        const owner = await ServerService.getOwnerId(serverId);
        if (owner === targetId && actorId !== owner && !instanceAdmin) {
          return sendError(response, "insufficient_permissions", "only the owner can change their own nickname", 403);
        }
        if (
          !instanceAdmin &&
          !(await PermissionService.checkUserHasServerPermission(serverId, actorId, "manage_nicknames"))
        ) {
          return sendError(response, "insufficient_permissions", undefined, 403);
        }
        const authority = await ServerRoleService.getAuthority(serverId, actorId, instanceAdmin);
        if (!authority.canManageEveryRole) {
          const targetRoles = await ServerMemberService.getRolesForUser(serverId, targetId);
          const targetHighest = targetRoles.reduce((highest, role) => Math.min(highest, role.position), Infinity);
          if (targetHighest <= authority.highestPosition) {
            return sendError(
              response,
              "insufficient_permissions",
              "you can only change nicknames of members below your own role",
              403,
            );
          }
        }
      }

      const previous = await ServerMemberService.checkMembership(serverId, targetId);
      await ServerMemberService.setNickname(serverId, targetId, nickname);
      await SocketService.emitToServer(serverId, SocketEventType.SERVER_MEMBER_UPDATED, {
        serverId,
        userId: targetId,
        nickname,
      });

      if (targetId !== actorId) {
        await AuditLogService.record(
          serverId,
          actorId,
          "member_nickname_update",
          { type: "user", id: targetId, name: await AuditLogService.userName(targetId) },
          { from: previous?.nickname ?? null, to: nickname },
        );
      }

      return sendSuccess<ISetNicknameResponse>(response, { member: { serverId, userId: targetId, nickname } });
    } catch (error) {
      next(error);
    }
  };

  /** make an invite link; the route checks create_invites */
  static createInviteLink = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) return sendError(response, "invalid_server_id");

      const link = await InviteLinkService.create(serverId, request.user!.id, {
        expiresInSeconds: request.body?.expiresInSeconds,
        maxUses: request.body?.maxUses,
      });
      await AuditLogService.record(
        serverId,
        request.user!.id,
        "invite_link_create",
        { type: "invite", name: link.code },
        { expiresAt: link.expiresAt, maxUses: link.maxUses },
      );
      return sendSuccess<IServerInviteLinkResponse>(response, { link }, 201);
    } catch (error) {
      if (error instanceof InviteLinkError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  /** usable links: everyone's for those who may manage invites, otherwise the caller's own */
  static listInviteLinks = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) return sendError(response, "invalid_server_id");
      const links = await InviteLinkService.list(serverId, request.user!.id, await canManageInvites(request, serverId));
      return sendSuccess<IServerInviteLinksResponse>(response, { links });
    } catch (error) {
      next(error);
    }
  };

  static revokeInviteLink = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) return sendError(response, "invalid_server_id");
      const link = await InviteLinkService.revoke(
        serverId,
        String(request.params.code),
        request.user!.id,
        await canManageInvites(request, serverId),
      );
      await AuditLogService.record(
        serverId,
        request.user!.id,
        "invite_link_revoke",
        { type: "invite", name: link.code },
        { uses: link.uses },
      );
      return sendSuccess<IApiResponse>(response, {});
    } catch (error) {
      if (error instanceof InviteLinkError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  /** what an invite link leads to; anyone signed in may look */
  static previewInviteLink = async (request, response, next) => {
    try {
      // an invite to a server on another instance is read from there
      const instance = remoteInstanceParam(request.query.instance);
      if (instance) {
        const invite = await FederationServers.previewRemote(request.user!.id, instance, String(request.params.code));
        return sendSuccess<IInviteLinkPreviewResponse>(response, { invite });
      }
      const invite = await InviteLinkService.preview(String(request.params.code), request.user!.id);
      return sendSuccess<IInviteLinkPreviewResponse>(response, { invite });
    } catch (error) {
      if (error instanceof InviteLinkError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  /** join a server with an invite link */
  static joinInviteLink = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const code = String(request.params.code);

      // joining a server on another instance happens there; we keep the copy it sends
      const instance = remoteInstanceParam(request.body?.instance);
      if (instance) {
        const joined = await FederationServers.joinRemote(userId, instance, code);
        return sendSuccess<IJoinInviteLinkResponse>(response, joined);
      }

      const joined = await InviteLinkService.join(code, userId);

      if (!joined.alreadyMember) {
        const [member, user] = await Promise.all([
          ServerMemberService.checkMembership(joined.serverId, userId),
          findUserById(userId),
        ]);
        await announceMemberJoined(joined.serverId, member, user);
        await AuditLogService.record(
          joined.serverId,
          userId,
          "member_join_link",
          { type: "user", id: userId, name: user?.username },
          { code },
        );
        AutoBadgeService.recordAction(userId, "server_join");
      }

      return sendSuccess<IJoinInviteLinkResponse>(response, {
        serverId: joined.serverId,
        alreadyMember: joined.alreadyMember,
      });
    } catch (error) {
      if (error instanceof InviteLinkError) return sendError(response, error.code, error.message, error.status);
      next(error);
    }
  };

  /** the server's audit log, newest first; the route checks view_audit_log */
  static getAuditLog = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) return sendError(response, "invalid_server_id");
      const number = (value: unknown) => {
        const parsed = Number(value);
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
      };
      const log = await AuditLogService.list(serverId, {
        before: number(request.query.before),
        limit: number(request.query.limit),
        action: typeof request.query.action === "string" ? request.query.action : undefined,
        actorId: number(request.query.actorId),
      });
      return sendSuccess<IAuditLogResponse>(response, log);
    } catch (error) {
      next(error);
    }
  };

  // search for members in a server by username
  static searchMembers = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);

      const searchQuery = request.query.q as string;
      if (!searchQuery || searchQuery.trim().length === 0) {
        return sendError(response, "search_query_required");
      }

      const members = await ServerMemberService.searchMembers(serverId, searchQuery.trim());
      return sendSuccess<ISearchServerMembersResponse>(response, { members });
    } catch (error) {
      next(error);
    }
  };

  // servers the caller could invite a friend to, and the ones that friend is banned from
  static listInvitableServers = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      // resolved from the GUID in the path by resolveUserGuid
      const targetUserId = Number(request.params.userId);

      if (targetUserId === userId) {
        return sendSuccess<IInvitableServersResponse>(response, {
          serverIds: [],
          bannedServerIds: [],
          pendingServerIds: [],
        });
      }

      // invites go only to friends, so this is only for them too
      if (!(await UserService.areFriends(userId, targetUserId))) {
        return sendError(response, "can_only_invite_friends", undefined, 403);
      }

      const invitable = await ServerService.listInvitableFor(
        userId,
        targetUserId,
        request.user!.instanceRole === "ADMIN",
      );
      return sendSuccess<IInvitableServersResponse>(response, invitable);
    } catch (error) {
      next(error);
    }
  };

  // invite a friend: a direct message from the inviter that they accept or decline
  static sendInvite = async (request, response, next) => {
    try {
      const serverId = parseInt(request.params.serverId);
      if (isNaN(serverId)) {
        return sendError(response, "invalid_server_id");
      }

      const [inviteeId] = (await userIdsFromGuids([request.body?.userGuid])) ?? [];
      if (inviteeId === undefined) return sendError(response, "user_not_found", undefined, 404);

      const sent = await ServerInviteService.send(serverId, request.user!.id, inviteeId);
      if ("problem" in sent) return sendInviteProblem(response, sent.problem);

      await announceSentInvite(sent);

      return sendSuccess<ISendServerInviteResponse>(response, { message: sent.message });
    } catch (error) {
      next(error);
    }
  };

  // accept an invite sent to you, joining its server
  static acceptInvite = async (request, response, next) => {
    try {
      const userId = request.user!.id;
      const inviteId = parseInt(request.params.inviteId);

      if (isNaN(inviteId)) {
        return sendError(response, "invite_not_found", undefined, 404);
      }

      const accepted = await ServerInviteService.accept(inviteId, userId);
      // a void invite is cancelled before it is refused, so its card says so
      await announceInviteChanges(accepted.resolved);
      if ("problem" in accepted) return sendInviteProblem(response, accepted.problem);

      if (accepted.joined) {
        const [member, user] = await Promise.all([
          ServerMemberService.checkMembership(accepted.serverId, userId),
          findUserById(userId),
        ]);
        await announceMemberJoined(accepted.serverId, member, user);
        AutoBadgeService.recordAction(userId, "server_join");
      }

      const answered = accepted.resolved.find((entry) => entry.messageId === accepted.messageId);
      return sendSuccess<IAcceptServerInviteResponse>(response, {
        serverId: accepted.serverId,
        invite: answered?.invite ?? null,
      });
    } catch (error) {
      next(error);
    }
  };

  // decline an invite sent to you
  static declineInvite = async (request, response, next) => {
    try {
      const inviteId = parseInt(request.params.inviteId);

      if (isNaN(inviteId)) {
        return sendError(response, "invite_not_found", undefined, 404);
      }

      const declined = await ServerInviteService.decline(inviteId, request.user!.id);
      if ("problem" in declined) return sendInviteProblem(response, declined.problem);

      await announceInviteChanges(declined.resolved);
      return sendSuccess<IDeclineServerInviteResponse>(response, { invite: declined.resolved[0]?.invite ?? null });
    } catch (error) {
      next(error);
    }
  };
}
