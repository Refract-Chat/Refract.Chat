import { ApplicationError } from "../lib/applicationError";
import {
  ChannelType,
  IServerRoleSystemKey,
  SYSTEM_ROLE_KEYS,
  hasChannelPermission,
  MAX_SERVER_NAME_LENGTH,
  MAX_SERVER_DESCRIPTION_LENGTH,
} from "@refract-chat/sdk";
import { Op } from "sequelize";

import { transformMediaObject } from "../lib/media";
import { applyFederationFields } from "../lib/federationFields";
import { generateGuid } from "../lib/utils";
import { DEFAULT_MEMBER_SYSTEM_KEY, STANDARD_ROLES } from "../lib/standardRoles";
import { serializePermissions } from "@refract-chat/sdk";
import MediaService from "./media";
import PermissionService from "./permission";

import database from "../../models";
import { USER_STANDARD_FEDERATED_ATTRIBUTES } from "../lib/userAttributes";
const {
  Server,
  ServerRole,
  ServerMember,
  ServerMemberRole,
  ServerBan,
  ServerInvite,
  Message,
  Channel,
  ChannelMember,
  ChannelCategory,
  Media,
  User,
  sequelize,
} = database;

function normalizeNullableMediaId(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const mediaId = Number.parseInt(String(value), 10);
  return Number.isNaN(mediaId) || mediaId <= 0 ? null : mediaId;
}

function applyIconBannerMedia(target: any): void {
  if (!target) return;
  applyFederationFields(target);

  target.icon = target.iconMedia ? transformMediaObject(target.iconMedia) : null;
  delete target.iconMedia;

  target.banner = target.bannerMedia ? transformMediaObject(target.bannerMedia) : null;
  delete target.bannerMedia;
}

export default class ServerService {
  // what the standard member role can do in every channel; see lib/standardRoles
  static readonly DEFAULT_CHANNEL_MEMBER_PERMS = STANDARD_ROLES.find(
    (role) => role.systemKey === DEFAULT_MEMBER_SYSTEM_KEY,
  )!.defaultChannelPermissionMask;

  static async getCount(): Promise<number> {
    const count = await Server.count();
    return count;
  }

  /** The server's row, with the columns responses leave out (which instance owns it). */
  static async getRow(serverId: number) {
    return Server.findByPk(serverId);
  }

  /**
   * A server with its roles and categories, and unless `members` is false its
   * whole member list. Broadcasts leave the members out: they go to every
   * member, members have their own events, and clients read the list on load.
   */
  static async getOne(serverId: number, { members = true }: { members?: boolean } = {}) {
    const server = await Server.findByPk(serverId, {
      include: [
        { model: ServerRole, as: "roles" },
        ...(members ? [ServerService.memberInclude()] : []),
        // No channels: this goes to every member (and is broadcast on
        // SERVER_UPDATED), and some channels are private. Each member reads the
        // channels they can see from ChannelService.listByServerForUser.
        { model: ChannelCategory, as: "categories" },
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });

    if (!server) return null;

    const serverObj = server.toJSON();

    applyIconBannerMedia(serverObj);

    serverObj.members?.forEach((member) => {
      applyIconBannerMedia(member.user);

      member.roles = (member.roles || []).map((memberRole) => memberRole.role);
    });

    return serverObj;
  }

  private static memberInclude() {
    return {
      model: ServerMember,
      as: "members",
      include: [
        {
          model: User,
          as: "user",
          attributes: USER_STANDARD_FEDERATED_ATTRIBUTES,
          include: [
            {
              model: Media,
              as: "iconMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
            {
              model: Media,
              as: "bannerMedia",
              attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
            },
          ],
        },
        {
          model: ServerMemberRole,
          as: "roles",
          attributes: ["roleId"],
          include: [
            {
              model: ServerRole,
              as: "role",
              attributes: [
                "id",
                "name",
                "color",
                "position",
                "serverPermissionMask",
                "defaultChannelPermissionMask",
                "systemKey",
              ],
            },
          ],
        },
      ],
    };
  }

  static async list() {
    const servers = await Server.findAll({
      include: [
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });

    return servers.map((server) => {
      const serverObj = server.toJSON();
      applyIconBannerMedia(serverObj);
      return serverObj;
    });
  }

  /**
   * The servers `inviterId` could invite `userId` to: ones they are in and may
   * invite to, and `userId` is not already in.
   *
   * The ones `userId` is banned from, or already has an unanswered invite to
   * from `inviterId`, come back separately rather than being left out: a server
   * missing from the list for no visible reason reads as a bug.
   */
  static async listInvitableFor(
    inviterId: number,
    userId: number,
    inviterIsInstanceAdmin: boolean,
  ): Promise<{ serverIds: number[]; bannedServerIds: number[]; pendingServerIds: number[] }> {
    const [inviterMemberships, userMemberships, bans, pendingInvites] = await Promise.all([
      ServerMember.findAll({ where: { userId: inviterId }, attributes: ["serverId"] }),
      ServerMember.findAll({ where: { userId }, attributes: ["serverId"] }),
      // a temporary ban that has run out no longer counts
      ServerBan.findAll({
        where: { userId, [Op.or]: [{ expiresAt: null }, { expiresAt: { [Op.gt]: new Date() } }] },
        attributes: ["serverId"],
      }),
      // an invite whose message is gone cannot be answered, so it does not count
      ServerInvite.findAll({
        where: { inviterId, inviteeId: userId, status: "pending" },
        attributes: ["serverId"],
        include: [{ model: Message, as: "message", attributes: ["id"], required: true }],
      }),
    ]);

    const alreadyIn = new Set<number>(userMemberships.map((membership) => membership.serverId));
    const candidates: number[] = inviterMemberships
      .map((membership) => membership.serverId)
      .filter((serverId) => !alreadyIn.has(serverId));

    // the rule the invite route applies: instance admins, or `create_invites`,
    // which `server_admin` implies
    const allowed = await Promise.all(
      candidates.map(
        (serverId) =>
          inviterIsInstanceAdmin ||
          PermissionService.checkUserHasServerPermission(serverId, inviterId, "create_invites"),
      ),
    );
    const invitable = candidates.filter((_serverId, index) => allowed[index]);

    const banned = new Set<number>(bans.map((ban) => ban.serverId));
    const pending = new Set<number>(pendingInvites.map((invite) => invite.serverId));
    return {
      serverIds: invitable.filter((serverId) => !banned.has(serverId) && !pending.has(serverId)),
      bannedServerIds: invitable.filter((serverId) => banned.has(serverId)),
      pendingServerIds: invitable.filter((serverId) => pending.has(serverId) && !banned.has(serverId)),
    };
  }

  /**
   * Whether a member gets to see a server at all.
   *
   * Membership alone is not enough: if none of their roles lets them view any
   * channel there is nothing in it for them, so it stays out of their list. The
   * owner and admins always see it, since they may be the ones who need to fix
   * the roles.
   */
  static async isVisibleTo(serverId: number, userId: number): Promise<boolean> {
    const server = await Server.findByPk(serverId, { attributes: ["id", "createdBy"] });
    if (!server) return false;
    if (server.createdBy === userId) return true;
    if (await PermissionService.checkUserHasServerPermission(serverId, userId, "server_admin")) return true;

    const channels = await Channel.findAll({ where: { serverId }, attributes: ["id", "isPrivate"] });
    const masks = await PermissionService.computeServerChannelMasks(serverId, [userId], channels);
    const byChannel = masks.get(userId);
    return channels.some((channel) => hasChannelPermission(byChannel?.get(channel.id) ?? 0n, "view_channel"));
  }

  /**
   * List servers where the user is a member, including their roles and basic info about other members (for display in server list)
   * @param userId the user to list servers for
   * @returns list of servers with membership info for the user
   */
  static async listByUser(userId: number) {
    // firsxt get the servers they are a member of
    const memberServers = await ServerMember.findAll({
      where: { userId },
      attributes: ["serverId"],
    });

    const memberOf = memberServers.map((ms) => ms.serverId);
    const visibility = await Promise.all(memberOf.map((serverId) => this.isVisibleTo(serverId, userId)));
    const serverIds = memberOf.filter((_serverId, index) => visibility[index]);
    if (serverIds.length === 0) return [];

    // get all servers where the user is a member
    const servers = await Server.findAll({
      where: { id: serverIds },
      include: [
        {
          model: ServerMember,
          as: "members",
          required: true,
          attributes: ["userId", "serverId", "nickname", "timeoutUntil", "createdAt", "updatedAt"],
          include: [
            // the user record for the member
            {
              model: User,
              as: "user",
              attributes: USER_STANDARD_FEDERATED_ATTRIBUTES,
              include: [
                {
                  model: Media,
                  as: "iconMedia",
                  attributes: [
                    "id",
                    "guid",
                    "mediaType",
                    "mediaSize",
                    "extension",
                    "storageUrl",
                    "createdAt",
                    "updatedAt",
                  ],
                },
                {
                  model: Media,
                  as: "bannerMedia",
                  attributes: [
                    "id",
                    "guid",
                    "mediaType",
                    "mediaSize",
                    "extension",
                    "storageUrl",
                    "createdAt",
                    "updatedAt",
                  ],
                },
              ],
            },
            // the list of roles for the user in this server
            {
              model: ServerMemberRole,
              as: "roles",
              attributes: ["roleId"],
              include: [
                {
                  model: ServerRole,
                  as: "role",
                  attributes: [
                    "id",
                    "name",
                    "color",
                    "position",
                    "serverPermissionMask",
                    "defaultChannelPermissionMask",
                    "systemKey",
                  ],
                },
              ],
            },
          ],
        },
        {
          model: Media,
          as: "iconMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
        {
          model: Media,
          as: "bannerMedia",
          attributes: ["id", "guid", "mediaType", "mediaSize", "extension", "storageUrl", "createdAt", "updatedAt"],
        },
      ],
    });

    return servers.map((server) => {
      const serverObj = server.toJSON();

      applyIconBannerMedia(serverObj);

      // transform user icon/banner in each member and re-write the roles
      serverObj.members.forEach((member) => {
        applyIconBannerMedia(member.user);

        member.roles = member.roles.map((memberRole) => {
          return memberRole.role;
        });
      });

      return serverObj;
    });
  }

  static async create(payload: {
    name: string;
    description?: string | null;
    color?: string | null;
    createdBy: number;
  }): Promise<{
    server: any;
    roles: Record<IServerRoleSystemKey, any>;
    category: any;
    channels: {
      text: any;
      voice: any;
    };
  }> {
    // check values
    if (typeof payload.name !== "string" || !payload.name.trim()) {
      throw new ApplicationError("name_required", "Enter a server name.", 400);
    }
    if (!Number.isSafeInteger(payload.createdBy) || payload.createdBy <= 0) {
      throw new ApplicationError("invalid_parameters", "A valid server creator is required.", 400);
    }
    if (payload.description != null && typeof payload.description !== "string") {
      throw new ApplicationError("invalid_parameters", "Enter a text description for the server.", 400);
    }

    if (payload.name.trim().length > MAX_SERVER_NAME_LENGTH) {
      throw new ApplicationError(
        "invalid_parameters",
        `Server names can contain at most ${MAX_SERVER_NAME_LENGTH} characters.`,
        400,
      );
    }

    if (payload.description && payload.description.length > MAX_SERVER_DESCRIPTION_LENGTH) {
      throw new ApplicationError(
        "invalid_parameters",
        `Server descriptions can contain at most ${MAX_SERVER_DESCRIPTION_LENGTH} characters.`,
        400,
      );
    }

    if (payload.color && !/^#?[0-9A-Fa-f]{6}$/.test(payload.color)) {
      throw new ApplicationError("invalid_parameters", "Choose a valid hex colour, such as #336699.", 400);
    }

    // Create server + default roles + membership + default channel in a transaction
    const createdServer = await sequelize.transaction(async (t: any) => {
      const server = await Server.create(
        {
          guid: generateGuid("server"),
          name: payload.name,
          description: payload.description || null,
          color: payload.color || null,
          createdBy: payload.createdBy,
        },
        { transaction: t },
      );

      // the standard roles, owner first at position 0
      const roles = {} as Record<IServerRoleSystemKey, any>;
      for (const [position, standard] of STANDARD_ROLES.entries()) {
        roles[standard.systemKey] = await ServerRole.create(
          {
            guid: generateGuid("role"),
            serverId: server.id,
            name: standard.name,
            color: standard.color,
            position,
            systemKey: standard.systemKey,
            serverPermissionMask: serializePermissions(standard.serverPermissionMask),
            defaultChannelPermissionMask: serializePermissions(standard.defaultChannelPermissionMask),
          },
          { transaction: t },
        );
      }

      if (SYSTEM_ROLE_KEYS.some((key) => !roles[key])) {
        throw new Error("Failed to create default roles");
      }

      // new members join as members
      await server.update({ defaultRoleId: roles[DEFAULT_MEMBER_SYSTEM_KEY].id }, { transaction: t });

      // General Category
      const generalCategory = await ChannelCategory.create(
        {
          guid: generateGuid("category"),
          serverId: server.id,
          name: "General",
          position: 0,
          createdBy: payload.createdBy,
        },
        { transaction: t },
      );

      if (!generalCategory) {
        throw new Error("Failed to create default category");
      }

      // create server member for creator with the owner role
      const creatorMember = await ServerMember.create(
        { serverId: server.id, userId: payload.createdBy },
        { transaction: t },
      );

      await ServerMemberRole.create(
        {
          serverId: server.id,
          serverMemberId: creatorMember.id,
          userId: payload.createdBy,
          roleId: roles.owner.id,
        },
        { transaction: t },
      );

      // create a default "general" channel and add the creator
      const textChannel = await Channel.create(
        {
          serverId: server.id,
          categoryId: generalCategory.id,
          guid: generateGuid("channel"),

          name: "general",
          type: ChannelType.SERVER_TEXT,
          position: 10,

          createdBy: payload.createdBy,
        },
        { transaction: t },
      );

      const voiceChannel = await Channel.create(
        {
          serverId: server.id,
          categoryId: generalCategory.id,
          guid: generateGuid("channel"),

          name: "General Voice",
          type: ChannelType.SERVER_VOICE,
          position: 20,

          createdBy: payload.createdBy,
        },
        { transaction: t },
      );

      if (!textChannel || !voiceChannel) {
        throw new Error("Failed to create default channels");
      }

      return {
        server: server.toJSON(),
        roles: {
          owner: roles.owner.toJSON(),
          admin: roles.admin.toJSON(),
          moderator: roles.moderator.toJSON(),
          member: roles.member.toJSON(),
          guest: roles.guest.toJSON(),
        },
        category: generalCategory.toJSON(),
        channels: {
          text: textChannel.toJSON(),
          voice: voiceChannel,
        },
      };
    });

    return createdServer;
  }

  static async update(serverId: number, changes: Partial<any>, transaction?: any) {
    const server = await Server.findByPk(serverId, {
      transaction,
      ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}),
    });
    if (!server) return null;
    await server.update(changes, { transaction });
    return server;
  }

  static async getMediaRefs(
    serverId: number,
  ): Promise<{ id: number; icon: number | null; banner: number | null } | null> {
    const server = await Server.findByPk(serverId, {
      attributes: ["id", "icon", "banner"],
    });

    if (!server) return null;

    const serverObj = server.toJSON ? server.toJSON() : server;
    return {
      id: serverObj.id,
      icon: normalizeNullableMediaId(serverObj.icon),
      banner: normalizeNullableMediaId(serverObj.banner),
    };
  }

  static async updateWithMedia(
    serverId: number,
    changes: Partial<any>,
    linkedMediaIds: number[],
    removedMediaIds: number[],
  ) {
    return sequelize.transaction(async (transaction: any) => {
      const updated = await this.update(serverId, changes, transaction);
      if (!updated) {
        return null;
      }

      if (linkedMediaIds.length > 0) {
        await MediaService.markMedia(linkedMediaIds, "linked", transaction);
      }

      if (removedMediaIds.length > 0) {
        await MediaService.markMedia(removedMediaIds, "removed", transaction);
      }

      return updated;
    });
  }

  /**
   * Hand a server to another member.
   *
   * The owner role follows ownership, so it moves too. The previous owner is
   * given the Admin role - or failing that the role new members get - since
   * under deny first a member left with no roles would see nothing at all.
   * Callers check that it is the owner asking and the new owner is a member.
   */
  static async transferOwnership(serverId: number, newOwnerId: number): Promise<{ previousOwnerId: number }> {
    const newOwner = await User.findByPk(newOwnerId, { attributes: ["id", "isBot"] });
    if (newOwner?.isBot) {
      throw new ApplicationError("insufficient_permissions", "Bots cannot own servers.", 403);
    }
    const server = await Server.findByPk(serverId);
    if (!server) throw new Error("server not found");
    const previousOwnerId: number = server.createdBy;

    const [roles, previousMember, newMember] = await Promise.all([
      ServerRole.findAll({ where: { serverId, systemKey: ["owner", "admin"] } }),
      ServerMember.findOne({ where: { serverId, userId: previousOwnerId } }),
      ServerMember.findOne({ where: { serverId, userId: newOwnerId } }),
    ]);
    if (!newMember) throw new Error("new owner is not a member");
    const ownerRole = roles.find((role) => role.systemKey === "owner");
    const keepRoleId: number | null =
      roles.find((role) => role.systemKey === "admin")?.id ?? server.defaultRoleId ?? null;

    await sequelize.transaction(async (transaction: any) => {
      if (ownerRole) {
        await ServerMemberRole.destroy({ where: { serverId, roleId: ownerRole.id }, transaction });
        await ServerMemberRole.create(
          { serverId, serverMemberId: newMember.id, userId: newOwnerId, roleId: ownerRole.id },
          { transaction },
        );
      }
      if (previousMember && keepRoleId) {
        const held = await ServerMemberRole.findOne({
          where: { serverMemberId: previousMember.id, roleId: keepRoleId },
          transaction,
        });
        if (!held) {
          await ServerMemberRole.create(
            { serverId, serverMemberId: previousMember.id, userId: previousOwnerId, roleId: keepRoleId },
            { transaction },
          );
        }
      }
      await server.update({ createdBy: newOwnerId }, { transaction });
    });

    await PermissionService.invalidateServerMember(serverId, previousOwnerId);
    await PermissionService.invalidateServerMember(serverId, newOwnerId);
    return { previousOwnerId };
  }

  /** who owns a server, or null when there is no such server */
  static async getOwnerId(serverId: number): Promise<number | null> {
    const server = await Server.findByPk(serverId, { attributes: ["id", "createdBy"] });
    return server ? server.createdBy : null;
  }
}
